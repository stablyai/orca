//! Direct Win32 ConPTY implementation (`kernel32.dll` `CreatePseudoConsole` with `dwFlags = 0`).
//! Avoids `PSEUDOCONSOLE_INHERIT_CURSOR` hangs on headless spawns, `conpty.dll` search-order
//! hijacking, and `portable-pty` `PATHEXT` panics.

#[cfg(windows)]
use std::ffi::{c_void, OsStr};
#[cfg(windows)]
use std::fs::File;
#[cfg(windows)]
use std::io;
#[cfg(windows)]
use std::os::windows::ffi::OsStrExt;
#[cfg(windows)]
use std::os::windows::io::FromRawHandle;
#[cfg(windows)]
use std::path::{Path, PathBuf};

/// Sanitizes a Windows `PATHEXT` value into non-empty dot-prefixed extensions without panicking.
#[cfg(any(windows, test))]
pub fn sanitize_pathext_entries(pathext: Option<&str>) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(raw) = pathext {
        for segment in raw.split(';') {
            let trimmed = segment.trim();
            if trimmed.len() >= 2 && trimmed.starts_with('.') {
                out.push(trimmed.to_string());
            }
        }
    }
    if out.is_empty() {
        out.extend([".COM", ".EXE", ".BAT", ".CMD"].iter().map(|s| (*s).to_string()));
    }
    out
}

/// Quotes one argument according to Win32 `CommandLineToArgvW` / MS CRT parsing rules.
#[cfg(any(windows, test))]
pub fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.chars().any(|c| matches!(c, ' ' | '\t' | '\n' | '\x0b' | '"')) {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            for _ in 0..(backslashes * 2 + 1) {
                out.push('\\');
            }
            out.push('"');
            backslashes = 0;
        } else {
            for _ in 0..backslashes {
                out.push('\\');
            }
            backslashes = 0;
            out.push(ch);
        }
    }
    for _ in 0..(backslashes * 2) {
        out.push('\\');
    }
    out.push('"');
    out
}

/// Builds a Win32 command-line string for `CreateProcessW`.
#[cfg(any(windows, test))]
pub fn build_windows_command_line(program: &str, args: &[String]) -> String {
    let mut cmd = quote_windows_arg(program);
    for arg in args {
        cmd.push(' ');
        cmd.push_str(&quote_windows_arg(arg));
    }
    cmd
}

/// Encodes a case-insensitively sorted UTF-16 NUL-delimited Windows environment block.
#[cfg(any(windows, test))]
pub fn build_windows_env_block(env_pairs: &[(String, String)]) -> Vec<u16> {
    let mut deduped: Vec<(String, String, String)> = Vec::with_capacity(env_pairs.len());
    for (k, v) in env_pairs {
        if k.is_empty() || k.contains('=') || k.contains('\0') || v.contains('\0') {
            continue;
        }
        let upper = k.to_ascii_uppercase();
        if let Some(existing) = deduped.iter_mut().find(|(u, _, _)| *u == upper) {
            existing.1 = k.clone();
            existing.2 = v.clone();
        } else {
            deduped.push((upper, k.clone(), v.clone()));
        }
    }
    deduped.sort_by(|a, b| a.0.cmp(&b.0));

    let mut block = Vec::new();
    for (_, k, v) in deduped {
        block.extend(k.encode_utf16());
        block.push(b'=' as u16);
        block.extend(v.encode_utf16());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    block
}

#[cfg(windows)]
#[allow(clippy::upper_case_acronyms)]
mod win32 {
    use super::*;

    type HANDLE = *mut c_void;
    type HPCON = *mut c_void;
    type HRESULT = i32;
    type BOOL = i32;
    type DWORD = u32;
    type WORD = u16;

    const INVALID_HANDLE_VALUE: HANDLE = -1isize as HANDLE;
    const S_OK: HRESULT = 0;
    const INFINITE: DWORD = 0xFFFF_FFFF;
    const CREATE_SUSPENDED: DWORD = 0x0000_0004;
    const EXTENDED_STARTUPINFO_PRESENT: DWORD = 0x0008_0000;
    const CREATE_UNICODE_ENVIRONMENT: DWORD = 0x0000_0400;
    const STARTF_USESTDHANDLES: DWORD = 0x0000_0100;
    const PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE: usize = 0x0002_0016;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Coord {
        x: i16,
        y: i16,
    }

    #[repr(C)]
    struct SecurityAttributes {
        n_length: DWORD,
        lp_security_descriptor: *mut c_void,
        b_inherit_handle: BOOL,
    }

    #[repr(C)]
    struct StartupInfoW {
        cb: DWORD,
        lp_reserved: *mut u16,
        lp_desktop: *mut u16,
        lp_title: *mut u16,
        dw_x: DWORD,
        dw_y: DWORD,
        dw_x_size: DWORD,
        dw_y_size: DWORD,
        dw_x_count_chars: DWORD,
        dw_y_count_chars: DWORD,
        dw_fill_attribute: DWORD,
        dw_flags: DWORD,
        w_show_window: WORD,
        cb_reserved2: WORD,
        lp_reserved2: *mut u8,
        h_std_input: HANDLE,
        h_std_output: HANDLE,
        h_std_error: HANDLE,
    }

    #[repr(C)]
    struct StartupInfoExW {
        startup_info: StartupInfoW,
        lp_attribute_list: *mut c_void,
    }

    #[repr(C)]
    struct ProcessInformation {
        h_process: HANDLE,
        h_thread: HANDLE,
        dw_process_id: DWORD,
        dw_thread_id: DWORD,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreatePipe(
            h_read_pipe: *mut HANDLE,
            h_write_pipe: *mut HANDLE,
            lp_pipe_attributes: *const SecurityAttributes,
            n_size: DWORD,
        ) -> BOOL;
        fn CreatePseudoConsole(
            size: Coord,
            h_input: HANDLE,
            h_output: HANDLE,
            dw_flags: DWORD,
            ph_pc: *mut HPCON,
        ) -> HRESULT;
        fn ResizePseudoConsole(h_pc: HPCON, size: Coord) -> HRESULT;
        fn ClosePseudoConsole(h_pc: HPCON);
        fn InitializeProcThreadAttributeList(
            lp_attribute_list: *mut c_void,
            dw_attribute_count: DWORD,
            dw_flags: DWORD,
            lp_size: *mut usize,
        ) -> BOOL;
        fn UpdateProcThreadAttribute(
            lp_attribute_list: *mut c_void,
            dw_flags: DWORD,
            attribute: usize,
            lp_value: *mut c_void,
            cb_size: usize,
            lp_previous_value: *mut c_void,
            lp_return_size: *mut usize,
        ) -> BOOL;
        fn DeleteProcThreadAttributeList(lp_attribute_list: *mut c_void);
        fn CreateProcessW(
            lp_application_name: *const u16,
            lp_command_line: *mut u16,
            lp_process_attributes: *const SecurityAttributes,
            lp_thread_attributes: *const SecurityAttributes,
            b_inherit_handles: BOOL,
            dw_creation_flags: DWORD,
            lp_environment: *mut c_void,
            lp_current_directory: *const u16,
            lp_startup_info: *const StartupInfoW,
            lp_process_information: *mut ProcessInformation,
        ) -> BOOL;
        fn WaitForSingleObject(h_handle: HANDLE, dw_milliseconds: DWORD) -> DWORD;
        fn GetExitCodeProcess(h_process: HANDLE, lp_exit_code: *mut DWORD) -> BOOL;
        fn TerminateProcess(h_process: HANDLE, u_exit_code: u32) -> BOOL;
        fn ResumeThread(h_thread: HANDLE) -> DWORD;
        fn CloseHandle(h_object: HANDLE) -> BOOL;
    }

    struct OwnedHandle(HANDLE);
    // SAFETY: Win32 kernel HANDLEs are process-global tokens safe to share across threads;
    // TerminateProcess / WaitForSingleObject / GetExitCodeProcess are thread-safe, and
    // CloseHandle runs once when the final Arc<OwnedHandle> drops.
    unsafe impl Send for OwnedHandle {}
    // SAFETY: See Send rationale above.
    unsafe impl Sync for OwnedHandle {}

    impl OwnedHandle {
        fn into_raw(self) -> HANDLE {
            let raw = self.0;
            // Transfer ownership out before Drop runs without using mem::forget.
            let mut this = std::mem::ManuallyDrop::new(self);
            this.0 = std::ptr::null_mut();
            raw
        }
    }

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                // SAFETY: OwnedHandle uniquely owns this Win32 HANDLE.
                unsafe {
                    CloseHandle(self.0);
                }
                self.0 = std::ptr::null_mut();
            }
        }
    }

    struct AttrListGuard {
        _backing: Vec<usize>,
        ptr: *mut c_void,
    }

    impl Drop for AttrListGuard {
        fn drop(&mut self) {
            if !self.ptr.is_null() {
                // SAFETY: ptr was successfully initialized by InitializeProcThreadAttributeList.
                unsafe {
                    DeleteProcThreadAttributeList(self.ptr);
                }
                self.ptr = std::ptr::null_mut();
            }
        }
    }

    pub struct WinConPtyMaster {
        hpc: HPCON,
    }

    // SAFETY: HPCON is an opaque kernel pseudoconsole handle synchronized by PtySession::master Mutex.
    unsafe impl Send for WinConPtyMaster {}

    impl WinConPtyMaster {
        pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
            let coord = Coord {
                x: cols.clamp(1, i16::MAX as u16) as i16,
                y: rows.clamp(1, i16::MAX as u16) as i16,
            };
            // SAFETY: self.hpc is a live HPCON handle owned by self.
            let hr = unsafe { ResizePseudoConsole(self.hpc, coord) };
            if hr != S_OK {
                return Err(format!("ResizePseudoConsole failed: HRESULT 0x{hr:08x}"));
            }
            Ok(())
        }
    }

    impl Drop for WinConPtyMaster {
        fn drop(&mut self) {
            if !self.hpc.is_null() {
                // SAFETY: WinConPtyMaster uniquely owns this HPCON handle.
                unsafe {
                    ClosePseudoConsole(self.hpc);
                }
                self.hpc = std::ptr::null_mut();
            }
        }
    }

    pub struct WinConPtyKiller {
        handle: std::sync::Arc<OwnedHandle>,
    }

    impl WinConPtyKiller {
        pub fn kill(&mut self) {
            // SAFETY: self.handle.0 is a live owned process handle with PROCESS_TERMINATE rights.
            unsafe {
                let _ = TerminateProcess(self.handle.0, 1);
            }
        }
    }

    pub struct WinConPtyChild {
        handle: std::sync::Arc<OwnedHandle>,
        pid: u32,
    }

    impl WinConPtyChild {
        pub fn process_id(&self) -> Option<u32> {
            (self.pid != 0).then_some(self.pid)
        }

        pub fn clone_killer(&self) -> WinConPtyKiller {
            WinConPtyKiller {
                handle: std::sync::Arc::clone(&self.handle),
            }
        }

        pub fn wait(self) -> u32 {
            // SAFETY: self.handle.0 is a valid owned process handle.
            unsafe {
                WaitForSingleObject(self.handle.0, INFINITE);
                let mut code: DWORD = 1;
                if GetExitCodeProcess(self.handle.0, &mut code) != 0 {
                    code
                } else {
                    1
                }
            }
        }
    }

    fn to_wide_nul(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn create_pipe_pair() -> Result<(OwnedHandle, OwnedHandle), String> {
        let mut read: HANDLE = std::ptr::null_mut();
        let mut write: HANDLE = std::ptr::null_mut();
        let sa = SecurityAttributes {
            n_length: std::mem::size_of::<SecurityAttributes>() as DWORD,
            lp_security_descriptor: std::ptr::null_mut(),
            b_inherit_handle: 0,
        };
        // SAFETY: CreatePipe initializes read and write handles using the valid SecurityAttributes.
        let ok = unsafe { CreatePipe(&mut read, &mut write, &sa, 0) };
        if ok == 0 {
            return Err(format!("CreatePipe failed: {}", io::Error::last_os_error()));
        }
        Ok((OwnedHandle(read), OwnedHandle(write)))
    }

    fn env_lookup_ci<'a>(env_pairs: &'a [(String, String)], key: &str) -> Option<&'a str> {
        env_pairs
            .iter()
            .rev()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str())
    }

    fn resolve_windows_executable(
        file: &str,
        env_pairs: Option<&[(String, String)]>,
    ) -> String {
        let trimmed = file.trim();
        if trimmed.is_empty() {
            return file.to_string();
        }
        let pathext_owned;
        let pathext_ref = match env_pairs {
            Some(pairs) => env_lookup_ci(pairs, "PATHEXT"),
            None => {
                pathext_owned = std::env::var("PATHEXT").ok();
                pathext_owned.as_deref()
            }
        };
        let exts = sanitize_pathext_entries(pathext_ref);
        let candidate = Path::new(trimmed);

        let try_with_exts = |base: &Path| -> Option<PathBuf> {
            // For extensionless commands (e.g. npm or CLI shims), try PATHEXT wrappers (.cmd/.exe)
            // BEFORE bare `base.is_file()` so POSIX sh shims on PATH don't win and fail
            // CreateProcessW with ERROR_BAD_EXE_FORMAT (193).
            if base.extension().is_some() && base.is_file() {
                return Some(base.to_path_buf());
            }
            let base_str = base.as_os_str();
            for ext in &exts {
                let mut combined = base_str.to_os_string();
                combined.push(ext);
                let p = PathBuf::from(combined);
                if p.is_file() {
                    return Some(p);
                }
            }
            if base.extension().is_none() && base.is_file() {
                return Some(base.to_path_buf());
            }
            None
        };

        if candidate.is_absolute() || trimmed.contains('\\') || trimmed.contains('/') {
            if let Some(found) = try_with_exts(candidate) {
                return found.to_string_lossy().into_owned();
            }
            return trimmed.to_string();
        }

        let path_owned;
        let path_val = match env_pairs {
            Some(pairs) => env_lookup_ci(pairs, "PATH"),
            None => {
                path_owned = std::env::var("PATH").ok();
                path_owned.as_deref()
            }
        };
        if let Some(path_str) = path_val {
            for dir in std::env::split_paths(path_str) {
                if dir.as_os_str().is_empty() {
                    continue;
                }
                if let Some(found) = try_with_exts(&dir.join(trimmed)) {
                    return found.to_string_lossy().into_owned();
                }
            }
        }
        trimmed.to_string()
    }

    #[allow(clippy::too_many_arguments)]
    pub fn spawn_windows_conpty(
        file: &str,
        args: &[String],
        cwd: Option<&str>,
        env_pairs: Option<&[(String, String)]>,
        cols: u16,
        rows: u16,
        active_process_limit: Option<u32>,
    ) -> Result<
        (
            WinConPtyMaster,
            File,
            File,
            WinConPtyChild,
            Option<crate::process_inspect::OwnedWinJobHandle>,
        ),
        String,
    > {
        // Bind `master_slot` BEFORE the pipes so on any post-CreatePseudoConsole error/unwind,
        // Rust's reverse drop order closes `pty_out_read`/`pty_in_write` BEFORE `ClosePseudoConsole`,
        // avoiding a pre-Win11-24H2 hang when no reader thread is running yet.
        let mut master_slot: Option<WinConPtyMaster> = None;
        let (pty_in_read, pty_in_write) = create_pipe_pair()?;
        let (pty_out_read, pty_out_write) = create_pipe_pair()?;

        let coord = Coord {
            x: cols.clamp(1, i16::MAX as u16) as i16,
            y: rows.clamp(1, i16::MAX as u16) as i16,
        };
        let mut hpc: HPCON = std::ptr::null_mut();
        // SAFETY: Passing valid pipe handles and dwFlags = 0 (no PSEUDOCONSOLE_INHERIT_CURSOR)
        // matching node-pty defaults so headless spawns never block waiting on ESC[6n].
        let hr = unsafe { CreatePseudoConsole(coord, pty_in_read.0, pty_out_write.0, 0, &mut hpc) };
        if hr != S_OK || hpc.is_null() {
            return Err(format!("CreatePseudoConsole failed: HRESULT 0x{hr:08x}"));
        }
        let master_hpc = master_slot.insert(WinConPtyMaster { hpc }).hpc;
        // Close the pseudoconsole-side pipe ends immediately after CreatePseudoConsole duplicates them.
        drop(pty_in_read);
        drop(pty_out_write);

        let mut attr_size: usize = 0;
        // SAFETY: First call queries the required attribute-list byte size.
        unsafe {
            InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut attr_size);
        }
        if attr_size == 0 {
            return Err(format!(
                "InitializeProcThreadAttributeList size query failed: {}",
                io::Error::last_os_error()
            ));
        }
        let words = attr_size.div_ceil(std::mem::size_of::<usize>());
        let mut backing = vec![0usize; words];
        let attr_ptr = backing.as_mut_ptr().cast::<c_void>();
        // SAFETY: backing is suitably aligned and at least attr_size bytes long.
        let init_ok = unsafe { InitializeProcThreadAttributeList(attr_ptr, 1, 0, &mut attr_size) };
        if init_ok == 0 {
            return Err(format!(
                "InitializeProcThreadAttributeList failed: {}",
                io::Error::last_os_error()
            ));
        }
        let attr_guard = AttrListGuard {
            _backing: backing,
            ptr: attr_ptr,
        };

        // SAFETY: Attaching live HPCON to the initialized attribute list.
        let update_ok = unsafe {
            UpdateProcThreadAttribute(
                attr_guard.ptr,
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
                master_hpc,
                std::mem::size_of::<HPCON>(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if update_ok == 0 {
            return Err(format!(
                "UpdateProcThreadAttribute(PSEUDOCONSOLE) failed: {}",
                io::Error::last_os_error()
            ));
        }

        let resolved_file = resolve_windows_executable(file, env_pairs);
        let cmd_line_str = build_windows_command_line(&resolved_file, args);
        let mut cmd_line_wide = to_wide_nul(&cmd_line_str);

        let cwd_wide = cwd.filter(|c| !c.is_empty()).map(to_wide_nul);
        let cwd_ptr = cwd_wide.as_ref().map_or(std::ptr::null(), |v| v.as_ptr());

        let mut env_block = env_pairs.map(build_windows_env_block);
        let env_ptr = env_block
            .as_mut()
            .map_or(std::ptr::null_mut(), |v| v.as_mut_ptr().cast::<c_void>());

        // SAFETY: StartupInfoExW is a plain Win32 C struct valid when zero-initialized.
        let mut si: StartupInfoExW = unsafe { std::mem::zeroed() };
        si.startup_info.cb = std::mem::size_of::<StartupInfoExW>() as DWORD;
        // STARTF_USESTDHANDLES with null std handles prevents inheriting the bridge's RPC stdio
        // pipes so Windows binds the child's stdio strictly to CONIN$/CONOUT$ on the ConPTY.
        si.startup_info.dw_flags = STARTF_USESTDHANDLES;
        si.lp_attribute_list = attr_guard.ptr;

        // SAFETY: ProcessInformation is a plain Win32 C struct filled by CreateProcessW.
        let mut pi: ProcessInformation = unsafe { std::mem::zeroed() };
        // Start suspended so we assign the per-PTY Job Object before the child can fork any descendants.
        let mut flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED;
        if env_block.is_some() {
            flags |= CREATE_UNICODE_ENVIRONMENT;
        }

        // SAFETY: All pointers remain valid for the duration of CreateProcessW; cmd_line_wide is mutable NUL-terminated UTF-16.
        let created = unsafe {
            CreateProcessW(
                std::ptr::null(),
                cmd_line_wide.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                0,
                flags,
                env_ptr,
                cwd_ptr,
                &si.startup_info,
                &mut pi,
            )
        };
        drop(attr_guard);
        if created == 0 {
            return Err(format!(
                "CreateProcessW failed for '{}': {}",
                file,
                io::Error::last_os_error()
            ));
        }

        let proc_handle = OwnedHandle(pi.h_process);
        let thread_handle = OwnedHandle(pi.h_thread);
        let job = crate::process_inspect::OwnedWinJobHandle::create_and_assign_handle(
            proc_handle.0,
            active_process_limit,
        );
        if active_process_limit.is_some_and(|l| l > 0) && job.is_none() {
            drop(thread_handle);
            // SAFETY: proc_handle.0 is our owned suspended process handle; never resume without its ceiling job.
            unsafe {
                let _ = TerminateProcess(proc_handle.0, 1);
            }
            return Err(format!(
                "Failed to apply Windows active process limit job object for '{file}'"
            ));
        }

        // SAFETY: thread_handle.0 is the suspended primary thread returned by CreateProcessW.
        let prev_suspend = unsafe { ResumeThread(thread_handle.0) };
        drop(thread_handle);
        if prev_suspend == u32::MAX {
            let err = io::Error::last_os_error();
            // SAFETY: proc_handle.0 is our owned suspended process handle.
            unsafe {
                let _ = TerminateProcess(proc_handle.0, 1);
            }
            return Err(format!("ResumeThread failed for '{file}': {err}"));
        }

        let child = WinConPtyChild {
            handle: std::sync::Arc::new(proc_handle),
            pid: pi.dw_process_id,
        };

        // SAFETY: pty_out_read and pty_in_write are uniquely owned valid pipe handles transferred to File.
        let reader_file = unsafe { File::from_raw_handle(pty_out_read.into_raw()) };
        // SAFETY: pty_in_write is a uniquely owned valid pipe handle transferred to File.
        let writer_file = unsafe { File::from_raw_handle(pty_in_write.into_raw()) };
        let master = master_slot
            .take()
            .ok_or_else(|| "missing WinConPtyMaster after spawn".to_string())?;

        Ok((master, reader_file, writer_file, child, job))
    }
}

#[cfg(windows)]
pub use win32::{spawn_windows_conpty, WinConPtyChild, WinConPtyKiller, WinConPtyMaster};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_pathext_drops_empty_and_malformed_segments() {
        assert_eq!(
            sanitize_pathext_entries(Some(".COM;;.EXE; ;.;BAT;.CMD;")),
            vec![".COM", ".EXE", ".CMD"]
        );
        assert_eq!(
            sanitize_pathext_entries(Some(";;")),
            vec![".COM", ".EXE", ".BAT", ".CMD"]
        );
        assert_eq!(
            sanitize_pathext_entries(None),
            vec![".COM", ".EXE", ".BAT", ".CMD"]
        );
    }

    #[test]
    fn windows_command_line_quoting_matches_ms_crt_rules() {
        assert_eq!(
            build_windows_command_line(
                r"C:\Program Files\Git\bin\bash.exe",
                &["-c".into(), r#"echo "hello world" C:\foo\"#.into()]
            ),
            r#""C:\Program Files\Git\bin\bash.exe" -c "echo \"hello world\" C:\foo\\""#
        );
        assert_eq!(
            build_windows_command_line(
                r"C:\Windows\System32\cmd.exe",
                &["/d".into(), "/c".into(), "exit".into(), "0".into()]
            ),
            r"C:\Windows\System32\cmd.exe /d /c exit 0"
        );
    }

    #[test]
    fn windows_env_block_dedupes_and_sorts_case_insensitively() {
        let block = build_windows_env_block(&[
            ("Path".into(), r"C:\a".into()),
            ("TERM".into(), "xterm".into()),
            ("PATH".into(), r"C:\b".into()),
            ("alpha".into(), "1".into()),
        ]);
        let decoded = String::from_utf16(&block).unwrap();
        assert_eq!(decoded, "alpha=1\0PATH=C:\\b\0TERM=xterm\0\0");
    }
}
