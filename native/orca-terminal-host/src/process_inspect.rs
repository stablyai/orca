use std::collections::{HashMap, HashSet, VecDeque};
#[cfg(unix)]
use std::os::unix::io::RawFd;

const KNOWN_SHELLS: &[&str] = &[
    "sh",
    "bash",
    "zsh",
    "fish",
    "dash",
    "ash",
    "ksh",
    "tcsh",
    "csh",
    "nu",
    "pwsh",
    "powershell",
    "cmd",
];

pub fn is_known_shell_name(name: &str) -> bool {
    let trimmed = name.trim_start_matches('-').to_ascii_lowercase();
    let filename = trimmed.rsplit(['/', '\\']).next().unwrap_or(&trimmed);
    let base = filename.strip_suffix(".exe").unwrap_or(filename);
    KNOWN_SHELLS.contains(&base)
}

#[cfg(target_os = "macos")]
extern "C" {
    fn proc_name(pid: libc::c_int, buffer: *mut libc::c_void, buffersize: u32) -> libc::c_int;
    fn proc_listchildpids(
        ppid: libc::c_int,
        buffer: *mut libc::c_void,
        buffersize: libc::c_int,
    ) -> libc::c_int;
}

#[cfg(target_os = "macos")]
pub fn process_name_for_pid(pid: u32) -> Option<String> {
    if pid == 0 || pid > i32::MAX as u32 {
        return None;
    }
    let mut buf = [0u8; 256];
    // SAFETY: proc_name writes a NUL-terminated process name into buf up to buffersize bytes.
    let len = unsafe {
        proc_name(
            pid as libc::c_int,
            buf.as_mut_ptr().cast::<libc::c_void>(),
            buf.len() as u32,
        )
    };
    if len <= 0 {
        return None;
    }
    let slice = &buf[..(len as usize).min(buf.len())];
    let nul = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    let name = String::from_utf8_lossy(&slice[..nul]).trim().to_string();
    if name.is_empty() {
        None
    } else {
        Some(name)
    }
}

#[cfg(target_os = "macos")]
pub fn has_child_processes(pid: u32) -> bool {
    if pid == 0 || pid > i32::MAX as u32 {
        return false;
    }
    let mut child_pids = [0i32; 4];
    // SAFETY: proc_listchildpids writes up to buffersize bytes of pid_t entries and returns the count of PIDs.
    let count = unsafe {
        proc_listchildpids(
            pid as libc::c_int,
            child_pids.as_mut_ptr().cast::<libc::c_void>(),
            std::mem::size_of_val(&child_pids) as libc::c_int,
        )
    };
    count > 0
}

#[cfg(target_os = "linux")]
pub fn process_name_for_pid(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
    let trimmed = comm.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

#[cfg(target_os = "linux")]
pub fn has_child_processes(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    let Ok(tasks) = std::fs::read_dir(format!("/proc/{pid}/task")) else {
        return false;
    };
    for entry in tasks.flatten() {
        let children_path = entry.path().join("children");
        if let Ok(contents) = std::fs::read_to_string(children_path) {
            if !contents.trim().is_empty() {
                return true;
            }
        }
    }
    false
}

#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
pub fn process_name_for_pid(_pid: u32) -> Option<String> {
    None
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
pub fn has_child_processes(_pid: u32) -> bool {
    false
}

#[cfg(target_os = "macos")]
pub fn process_start_identity(pid: u32) -> Option<u64> {
    if pid == 0 || pid > i32::MAX as u32 {
        return None;
    }
    // SAFETY: proc_bsdinfo is a plain C struct valid when zero-initialized.
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: proc_pidinfo writes at most `size` bytes into `info` for PROC_PIDTBSDINFO.
    let rc = unsafe {
        libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut info as *mut libc::proc_bsdinfo).cast::<libc::c_void>(),
            size,
        )
    };
    if rc < size {
        return None;
    }
    Some(
        info.pbi_start_tvsec
            .wrapping_mul(1_000_000)
            .wrapping_add(info.pbi_start_tvusec),
    )
}

#[cfg(target_os = "linux")]
pub fn process_start_identity(pid: u32) -> Option<u64> {
    if pid == 0 {
        return None;
    }
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let after_comm = stat.rsplit_once(')')?.1;
    // Field 22 (starttime) is index 19 (0-based) in the whitespace-separated fields after ')'.
    after_comm.split_whitespace().nth(19)?.parse::<u64>().ok()
}

#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
pub fn process_start_identity(_pid: u32) -> Option<u64> {
    None
}

#[cfg(unix)]
fn normalize_tty_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let stripped = trimmed.strip_prefix("/dev/").unwrap_or(trimmed);
    if stripped.is_empty()
        || matches!(stripped, "?" | "??" | "-" | "0" | "console")
        || stripped.len() > 256
    {
        return None;
    }
    Some(stripped.to_string())
}

#[cfg(target_os = "macos")]
pub fn tty_name(master_fd: Option<RawFd>) -> Option<String> {
    let fd = master_fd?;
    let mut buf = [0u8; 128];
    // SAFETY: TIOCPTYGNAME writes a NUL-terminated slave PTY path (at most 128 bytes) into buf.
    let rc = unsafe { libc::ioctl(fd, libc::TIOCPTYGNAME as libc::c_ulong, buf.as_mut_ptr()) };
    if rc != 0 {
        return None;
    }
    let nul = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    normalize_tty_name(&String::from_utf8_lossy(&buf[..nul]))
}

#[cfg(target_os = "linux")]
pub fn tty_name(master_fd: Option<RawFd>) -> Option<String> {
    let fd = master_fd?;
    let mut buf = [0 as libc::c_char; 128];
    // SAFETY: ptsname_r writes a NUL-terminated slave PTY path into buf up to buf.len() bytes.
    let rc = unsafe { libc::ptsname_r(fd, buf.as_mut_ptr(), buf.len()) };
    if rc != 0 {
        return None;
    }
    let bytes: Vec<u8> = buf
        .iter()
        .take_while(|&&c| c != 0)
        .map(|&c| c as u8)
        .collect();
    normalize_tty_name(&String::from_utf8_lossy(&bytes))
}

#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
pub fn tty_name(_master_fd: Option<RawFd>) -> Option<String> {
    None
}

#[cfg(unix)]
pub fn foreground_pgrp(master_fd: Option<RawFd>) -> Option<i32> {
    let fd = master_fd?;
    // SAFETY: fd is a live PTY master descriptor held under the session's master mutex.
    let pgrp = unsafe { libc::tcgetpgrp(fd) };
    if pgrp > 0 {
        Some(pgrp)
    } else {
        None
    }
}

#[cfg(unix)]
pub fn foreground_process_name_from_pgrp(
    pgrp: Option<i32>,
    shell_pid: Option<u32>,
) -> Option<String> {
    if let Some(pgrp) = pgrp {
        if let Some(name) = process_name_for_pid(pgrp as u32) {
            return Some(name);
        }
        // If a non-shell foreground pgrp owns the terminal (even if its leader exited),
        // never fall back to the shell name or idle detection would misclassify it as idle.
        if shell_pid.is_some_and(|sp| sp as i32 != pgrp) {
            return None;
        }
    }
    shell_pid.and_then(process_name_for_pid)
}

#[cfg_attr(unix, allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessTreeRow {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
    pub creation_time: Option<u64>,
}

#[cfg_attr(unix, allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsChildVerdict {
    NoChildren,
    Children,
    Unverifiable,
}

#[cfg_attr(unix, allow(dead_code))]
impl WindowsChildVerdict {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NoChildren => "no-children",
            Self::Children => "children",
            Self::Unverifiable => "unverifiable",
        }
    }
}

#[cfg_attr(unix, allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowsProcessTreeInspection {
    pub foreground_process: Option<String>,
    pub child_verdict: WindowsChildVerdict,
}

#[cfg_attr(unix, allow(dead_code))]
fn started_before(child: Option<u64>, parent: Option<u64>) -> bool {
    matches!((child, parent), (Some(c), Some(p)) if c < p)
}

#[cfg_attr(unix, allow(dead_code))]
fn is_conpty_helper_name(name: &str) -> bool {
    name.eq_ignore_ascii_case("conhost.exe") || name.eq_ignore_ascii_case("openconsole.exe")
}

#[cfg_attr(unix, allow(dead_code))]
fn is_unbranched_bash_chain(
    root_pid: u32,
    children_by_ppid: &HashMap<u32, Vec<&ProcessTreeRow>>,
    by_pid: &HashMap<u32, &ProcessTreeRow>,
) -> bool {
    let mut visited = HashSet::from([root_pid]);
    let mut parent_pid = root_pid;
    loop {
        let parent_start = by_pid.get(&parent_pid).and_then(|r| r.creation_time);
        let live_children: Vec<&ProcessTreeRow> = children_by_ppid
            .get(&parent_pid)
            .into_iter()
            .flatten()
            .copied()
            .filter(|c| {
                c.pid != parent_pid
                    && !visited.contains(&c.pid)
                    && !started_before(c.creation_time, parent_start)
                    && !(parent_pid == root_pid && is_conpty_helper_name(&c.name))
            })
            .collect();
        if live_children.is_empty() {
            return true;
        }
        if live_children.len() != 1 || !live_children[0].name.eq_ignore_ascii_case("bash.exe") {
            return false;
        }
        let next = live_children[0].pid;
        visited.insert(next);
        parent_pid = next;
    }
}

#[cfg_attr(unix, allow(dead_code))]
pub fn classify_windows_process_tree(
    shell_pid: u32,
    expected_start_time: Option<u64>,
    rows: &[ProcessTreeRow],
) -> WindowsProcessTreeInspection {
    let mut by_pid: HashMap<u32, &ProcessTreeRow> = HashMap::with_capacity(rows.len());
    let mut children_by_ppid: HashMap<u32, Vec<&ProcessTreeRow>> = HashMap::new();
    for row in rows {
        by_pid.insert(row.pid, row);
        children_by_ppid.entry(row.ppid).or_default().push(row);
    }

    let Some(shell) = by_pid.get(&shell_pid).copied() else {
        return WindowsProcessTreeInspection {
            foreground_process: None,
            child_verdict: WindowsChildVerdict::Unverifiable,
        };
    };
    if let (Some(expected), Some(live)) = (expected_start_time, shell.creation_time) {
        if live != expected {
            return WindowsProcessTreeInspection {
                foreground_process: None,
                child_verdict: WindowsChildVerdict::Unverifiable,
            };
        }
    }

    // Idle wsl.exe keeps Windows-side helpers (inner wsl.exe, wslhost.exe, conhost.exe).
    if shell.name.eq_ignore_ascii_case("wsl.exe") {
        return WindowsProcessTreeInspection {
            foreground_process: Some(shell.name.clone()),
            child_verdict: WindowsChildVerdict::NoChildren,
        };
    }

    let mut visited = HashSet::from([shell_pid]);
    let mut queue: VecDeque<(u32, usize)> = VecDeque::from([(shell_pid, 0)]);
    let mut descendants: Vec<(usize, &ProcessTreeRow)> = Vec::new();
    while let Some((pid, depth)) = queue.pop_front() {
        let parent_start = by_pid.get(&pid).and_then(|r| r.creation_time);
        if let Some(children) = children_by_ppid.get(&pid) {
            for &child in children {
                if child.pid == pid || visited.contains(&child.pid) {
                    continue;
                }
                if started_before(child.creation_time, parent_start) {
                    continue;
                }
                if pid == shell_pid && is_conpty_helper_name(&child.name) {
                    continue;
                }
                visited.insert(child.pid);
                descendants.push((depth + 1, child));
                queue.push_back((child.pid, depth + 1));
            }
        }
    }

    if descendants.is_empty() {
        return WindowsProcessTreeInspection {
            foreground_process: Some(shell.name.clone()),
            child_verdict: WindowsChildVerdict::NoChildren,
        };
    }

    // Git Bash launcher spawns a single inner MSYS bash.exe when idle.
    if shell.name.eq_ignore_ascii_case("bash.exe")
        && is_unbranched_bash_chain(shell_pid, &children_by_ppid, &by_pid)
    {
        return WindowsProcessTreeInspection {
            foreground_process: Some(shell.name.clone()),
            child_verdict: WindowsChildVerdict::NoChildren,
        };
    }

    let deepest_non_shell = descendants
        .iter()
        .filter(|(_, row)| !is_known_shell_name(&row.name))
        .max_by_key(|(depth, _)| *depth)
        .map(|(_, row)| row.name.clone());
    let deepest_any = descendants
        .iter()
        .max_by_key(|(depth, _)| *depth)
        .map(|(_, row)| row.name.clone());
    WindowsProcessTreeInspection {
        foreground_process: deepest_non_shell.or(deepest_any).or_else(|| Some(shell.name.clone())),
        child_verdict: WindowsChildVerdict::Children,
    }
}

#[cfg(windows)]
mod win32_inspect {
    use super::*;
    use std::ffi::c_void;

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const INVALID_HANDLE_VALUE: *mut c_void = -1isize as *mut c_void;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const MAX_PATH: usize = 260;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; MAX_PATH],
    }

    #[repr(C)]
    struct FileTime {
        dw_low_date_time: u32,
        dw_high_date_time: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> *mut c_void;
        fn Process32FirstW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            dw_process_id: u32,
        ) -> *mut c_void;
        fn GetProcessTimes(
            h_process: *mut c_void,
            lp_creation_time: *mut FileTime,
            lp_exit_time: *mut FileTime,
            lp_kernel_time: *mut FileTime,
            lp_user_time: *mut FileTime,
        ) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    pub fn process_start_identity(pid: u32) -> Option<u64> {
        if pid == 0 {
            return None;
        }
        // SAFETY: OpenProcess with PROCESS_QUERY_LIMITED_INFORMATION performs a read-only handle open.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return None;
        }
        let mut creation = FileTime {
            dw_low_date_time: 0,
            dw_high_date_time: 0,
        };
        let mut exit = FileTime {
            dw_low_date_time: 0,
            dw_high_date_time: 0,
        };
        let mut kernel = FileTime {
            dw_low_date_time: 0,
            dw_high_date_time: 0,
        };
        let mut user = FileTime {
            dw_low_date_time: 0,
            dw_high_date_time: 0,
        };
        // SAFETY: handle is a valid process handle and all four FileTime outputs are valid stack pointers.
        let ok = unsafe {
            GetProcessTimes(
                handle,
                &mut creation,
                &mut exit,
                &mut kernel,
                &mut user,
            )
        };
        // SAFETY: handle was returned by OpenProcess and is closed exactly once.
        unsafe {
            CloseHandle(handle);
        }
        if ok == 0 {
            return None;
        }
        Some(((creation.dw_high_date_time as u64) << 32) | (creation.dw_low_date_time as u64))
    }

    fn snapshot_process_rows() -> Option<Vec<ProcessTreeRow>> {
        // SAFETY: CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) captures the system process list.
        let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snap.is_null() || snap == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry = ProcessEntry32W {
            dw_size: std::mem::size_of::<ProcessEntry32W>() as u32,
            cnt_usage: 0,
            th32_process_id: 0,
            th32_default_heap_id: 0,
            th32_module_id: 0,
            cnt_threads: 0,
            th32_parent_process_id: 0,
            pc_pri_class_base: 0,
            dw_flags: 0,
            sz_exe_file: [0u16; MAX_PATH],
        };
        let mut rows = Vec::new();
        // SAFETY: snap is a valid Toolhelp32 snapshot handle and entry.dw_size is initialized.
        let mut has_row = unsafe { Process32FirstW(snap, &mut entry) } != 0;
        while has_row {
            let nul = entry
                .sz_exe_file
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.sz_exe_file.len());
            let name = String::from_utf16_lossy(&entry.sz_exe_file[..nul]);
            rows.push(ProcessTreeRow {
                pid: entry.th32_process_id,
                ppid: entry.th32_parent_process_id,
                name,
                creation_time: None,
            });
            // SAFETY: snap is a valid Toolhelp32 snapshot handle and entry was populated by Process32FirstW/NextW.
            has_row = unsafe { Process32NextW(snap, &mut entry) } != 0;
        }
        // SAFETY: snap was returned by CreateToolhelp32Snapshot and is closed exactly once.
        unsafe {
            CloseHandle(snap);
        }
        Some(rows)
    }

    pub fn inspect_windows_process(
        shell_pid: u32,
        expected_start_time: Option<u64>,
    ) -> WindowsProcessTreeInspection {
        let Some(mut rows) = snapshot_process_rows() else {
            return WindowsProcessTreeInspection {
                foreground_process: None,
                child_verdict: WindowsChildVerdict::Unverifiable,
            };
        };
        // Populate creation times only for the shell and its candidate descendants to avoid querying every OS process.
        let mut children_by_ppid: HashMap<u32, Vec<usize>> = HashMap::new();
        let mut shell_idx: Option<usize> = None;
        for (idx, row) in rows.iter().enumerate() {
            if row.pid == shell_pid {
                shell_idx = Some(idx);
            }
            children_by_ppid.entry(row.ppid).or_default().push(idx);
        }
        if let Some(root_idx) = shell_idx {
            let mut visited = HashSet::from([shell_pid]);
            let mut queue = VecDeque::from([root_idx]);
            while let Some(idx) = queue.pop_front() {
                let pid = rows[idx].pid;
                rows[idx].creation_time = process_start_identity(pid);
                if let Some(children) = children_by_ppid.get(&pid) {
                    for &child_idx in children {
                        let child_pid = rows[child_idx].pid;
                        if visited.insert(child_pid) {
                            queue.push_back(child_idx);
                        }
                    }
                }
            }
        }
        classify_windows_process_tree(shell_pid, expected_start_time, &rows)
    }
}

#[cfg(windows)]
pub fn process_start_identity(pid: u32) -> Option<u64> {
    win32_inspect::process_start_identity(pid)
}

#[cfg(windows)]
pub fn inspect_windows_process(
    shell_pid: u32,
    expected_start_time: Option<u64>,
) -> WindowsProcessTreeInspection {
    win32_inspect::inspect_windows_process(shell_pid, expected_start_time)
}

#[cfg(windows)]
pub fn has_child_processes(pid: u32) -> bool {
    matches!(
        inspect_windows_process(pid, None).child_verdict,
        WindowsChildVerdict::Children
    )
}

#[cfg(windows)]
pub fn foreground_process_name(shell_pid: Option<u32>) -> Option<String> {
    shell_pid.and_then(|pid| inspect_windows_process(pid, None).foreground_process)
}

#[cfg(not(any(unix, windows)))]
pub fn foreground_process_name(_shell_pid: Option<u32>) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_login_and_plain_shell_names() {
        assert!(is_known_shell_name("-zsh"));
        assert!(is_known_shell_name("/bin/bash"));
        assert!(is_known_shell_name("pwsh.exe"));
        assert!(!is_known_shell_name("claude"));
        assert!(!is_known_shell_name("vim"));
    }

    #[cfg(unix)]
    #[test]
    fn normalizes_posix_tty_names() {
        assert_eq!(normalize_tty_name("/dev/ttys004").as_deref(), Some("ttys004"));
        assert_eq!(normalize_tty_name("/dev/pts/3").as_deref(), Some("pts/3"));
        assert_eq!(normalize_tty_name("ttys012").as_deref(), Some("ttys012"));
        assert_eq!(normalize_tty_name(""), None);
        assert_eq!(normalize_tty_name("?"), None);
        assert_eq!(normalize_tty_name("??"), None);
        assert_eq!(normalize_tty_name("-"), None);
        assert_eq!(normalize_tty_name("console"), None);
    }

    #[test]
    fn classifies_windows_process_trees_for_idle_busy_git_bash_wsl_and_recycled_pids() {
        let row = |pid, ppid, name: &str, creation_time| ProcessTreeRow {
            pid,
            ppid,
            name: name.to_string(),
            creation_time,
        };

        // Idle PowerShell (with a conhost helper and an unrelated older process with reused ppid).
        let idle = classify_windows_process_tree(
            100,
            Some(500),
            &[
                row(100, 10, "pwsh.exe", Some(500)),
                row(101, 100, "conhost.exe", Some(501)),
                row(102, 100, "unrelated.exe", Some(400)),
            ],
        );
        assert_eq!(idle.child_verdict, WindowsChildVerdict::NoChildren);
        assert_eq!(idle.foreground_process.as_deref(), Some("pwsh.exe"));

        // Busy PowerShell with nested child command.
        let busy = classify_windows_process_tree(
            100,
            Some(500),
            &[
                row(100, 10, "pwsh.exe", Some(500)),
                row(200, 100, "cmd.exe", Some(600)),
                row(201, 200, "node.exe", Some(610)),
            ],
        );
        assert_eq!(busy.child_verdict, WindowsChildVerdict::Children);
        assert_eq!(busy.foreground_process.as_deref(), Some("node.exe"));

        // Idle Git Bash launcher -> single MSYS bash.exe.
        let idle_git_bash = classify_windows_process_tree(
            300,
            Some(500),
            &[
                row(300, 10, "bash.exe", Some(500)),
                row(301, 300, "bash.exe", Some(510)),
            ],
        );
        assert_eq!(idle_git_bash.child_verdict, WindowsChildVerdict::NoChildren);

        // Busy Git Bash launcher -> MSYS bash.exe -> sleep.exe.
        let busy_git_bash = classify_windows_process_tree(
            300,
            Some(500),
            &[
                row(300, 10, "bash.exe", Some(500)),
                row(301, 300, "bash.exe", Some(510)),
                row(302, 301, "sleep.exe", Some(520)),
            ],
        );
        assert_eq!(busy_git_bash.child_verdict, WindowsChildVerdict::Children);
        assert_eq!(busy_git_bash.foreground_process.as_deref(), Some("sleep.exe"));

        // Idle wsl.exe with Windows-side helpers.
        let idle_wsl = classify_windows_process_tree(
            400,
            Some(500),
            &[
                row(400, 10, "wsl.exe", Some(500)),
                row(401, 400, "wslhost.exe", Some(510)),
            ],
        );
        assert_eq!(idle_wsl.child_verdict, WindowsChildVerdict::NoChildren);

        // Missing shell or recycled start time fails closed as Unverifiable.
        let missing = classify_windows_process_tree(999, Some(500), &[row(100, 10, "pwsh.exe", Some(500))]);
        assert_eq!(missing.child_verdict, WindowsChildVerdict::Unverifiable);
        let recycled = classify_windows_process_tree(100, Some(500), &[row(100, 10, "pwsh.exe", Some(999))]);
        assert_eq!(recycled.child_verdict, WindowsChildVerdict::Unverifiable);
    }

    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    #[test]
    fn inspects_current_process() {
        let pid = std::process::id();
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        assert!(process_name_for_pid(pid).is_some());
        let start = process_start_identity(pid);
        assert!(start.is_some());
        assert_eq!(start, process_start_identity(pid));
    }
}
