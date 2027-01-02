#[cfg(unix)]
use std::os::unix::io::RawFd;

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
    (!name.is_empty()).then_some(name)
}

#[cfg(target_os = "macos")]
pub fn has_child_processes_verified(pid: u32, expected_identity: Option<u64>) -> Option<bool> {
    if pid == 0 || pid > i32::MAX as u32 {
        return None;
    }
    let before = process_start_identity(pid)?;
    if expected_identity.is_some_and(|exp| before != exp) {
        return None;
    }
    let mut child_pids = [0i32; 4];
    // SAFETY: proc_listchildpids writes up to buffersize bytes of pid_t entries and returns count or -1.
    let count = unsafe {
        proc_listchildpids(
            pid as libc::c_int,
            child_pids.as_mut_ptr().cast::<libc::c_void>(),
            std::mem::size_of_val(&child_pids) as libc::c_int,
        )
    };
    if count < 0 {
        return None;
    }
    let after = process_start_identity(pid)?;
    (before == after).then_some(count > 0)
}

#[cfg(target_os = "linux")]
pub fn process_name_for_pid(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    let trimmed = std::fs::read_to_string(format!("/proc/{pid}/comm"))
        .ok()?
        .trim()
        .to_string();
    (!trimmed.is_empty()).then_some(trimmed)
}

#[cfg(target_os = "linux")]
pub fn has_child_processes_verified(pid: u32, expected_identity: Option<u64>) -> Option<bool> {
    if pid == 0 {
        return None;
    }
    let before = process_start_identity(pid)?;
    if expected_identity.is_some_and(|exp| before != exp) {
        return None;
    }
    let tasks = std::fs::read_dir(format!("/proc/{pid}/task")).ok()?;
    let mut saw_any_task = false;
    for entry in tasks {
        let entry = entry.ok()?;
        saw_any_task = true;
        let contents = std::fs::read_to_string(entry.path().join("children")).ok()?;
        if !contents.trim().is_empty() {
            let after = process_start_identity(pid)?;
            return (before == after).then_some(true);
        }
    }
    let after = process_start_identity(pid)?;
    (before == after && saw_any_task).then_some(false)
}

#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
pub fn process_name_for_pid(_pid: u32) -> Option<String> {
    None
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
#[allow(dead_code)]
pub fn has_child_processes_verified(_pid: u32, _expected_identity: Option<u64>) -> Option<bool> {
    None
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
    after_comm.split_whitespace().nth(19)?.parse::<u64>().ok()
}

#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
pub fn process_start_identity(_pid: u32) -> Option<u64> {
    None
}

#[cfg(unix)]
pub fn foreground_pgrp(master_fd: Option<RawFd>) -> Option<i32> {
    let fd = master_fd?;
    // SAFETY: fd is a live PTY master descriptor held under the session's master mutex.
    let pgrp = unsafe { libc::tcgetpgrp(fd) };
    (pgrp > 0).then_some(pgrp)
}

#[cfg(unix)]
pub fn foreground_process_name_from_pgid(
    fg_pgid: Option<i32>,
    shell_pid: Option<u32>,
) -> Option<String> {
    if let Some(pgrp) = fg_pgid {
        if let Some(name) = process_name_for_pid(pgrp as u32) {
            return Some(name);
        }
        if shell_pid.is_some_and(|sp| sp as i32 != pgrp) {
            return None;
        }
    }
    shell_pid.and_then(process_name_for_pid)
}

#[cfg(target_os = "macos")]
pub fn pty_slave_path(master_fd: RawFd) -> Option<String> {
    let mut buf = [0u8; 128];
    // SAFETY: TIOCPTYGNAME writes a NUL-terminated slave device path (<= 128 bytes) into `buf`.
    let rc = unsafe { libc::ioctl(master_fd, libc::TIOCPTYGNAME as libc::c_ulong, buf.as_mut_ptr()) };
    if rc < 0 {
        return None;
    }
    let nul = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    let name = std::str::from_utf8(&buf[..nul]).ok()?.trim();
    (!name.is_empty()).then(|| name.to_string())
}

#[cfg(target_os = "linux")]
pub fn pty_slave_path(master_fd: RawFd) -> Option<String> {
    let mut buf = [0 as libc::c_char; 128];
    // SAFETY: ptsname_r writes a NUL-terminated slave device path into `buf` of length `buf.len()`.
    let rc = unsafe { libc::ptsname_r(master_fd, buf.as_mut_ptr(), buf.len()) };
    if rc != 0 {
        return None;
    }
    // SAFETY: ptsname_r succeeded and NUL-terminated `buf`.
    let cstr = unsafe { std::ffi::CStr::from_ptr(buf.as_ptr()) };
    let name = cstr.to_str().ok()?.trim();
    (!name.is_empty()).then(|| name.to_string())
}

#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
pub fn pty_slave_path(_master_fd: RawFd) -> Option<String> {
    None
}

/// Per-PTY Windows Job Object providing atomic descendant tree termination and
/// process-ID membership enumeration without spawning helper processes.
#[cfg(windows)]
pub struct OwnedWinJobHandle {
    handle: *mut std::ffi::c_void,
}

#[cfg(windows)]
// SAFETY: Win32 Job Object HANDLEs are kernel handles safe to send/share across threads under a Mutex.
unsafe impl Send for OwnedWinJobHandle {}
#[cfg(windows)]
// SAFETY: Win32 Job Object HANDLEs are kernel handles safe to share across threads under a Mutex.
unsafe impl Sync for OwnedWinJobHandle {}

#[cfg(windows)]
impl OwnedWinJobHandle {
    /// Creates a non-kill-on-close Job Object, optionally applies `JOB_OBJECT_LIMIT_ACTIVE_PROCESS`
    /// and `JOB_OBJECT_LIMIT_BREAKAWAY_OK`, and assigns an already-open child process handle while
    /// CREATE_SUSPENDED so no fast descendant can escape the per-PTY job or process ceiling.
    pub fn create_and_assign_handle(
        proc_handle: *mut std::ffi::c_void,
        active_process_limit: Option<u32>,
        allow_breakaway: bool,
    ) -> Option<Self> {
        use std::ffi::c_void;
        if proc_handle.is_null() {
            return None;
        }
        const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
        const JOB_OBJECT_LIMIT_ACTIVE_PROCESS: u32 = 0x0000_0008;
        const JOB_OBJECT_LIMIT_BREAKAWAY_OK: u32 = 0x0000_0800;
        #[repr(C)]
        struct IoCounters {
            read_operation_count: u64,
            write_operation_count: u64,
            other_operation_count: u64,
            read_transfer_count: u64,
            write_transfer_count: u64,
            other_transfer_count: u64,
        }
        #[repr(C)]
        struct JobObjectBasicLimitInformation {
            per_process_user_time_limit: i64,
            per_job_user_time_limit: i64,
            limit_flags: u32,
            minimum_working_set_size: usize,
            maximum_working_set_size: usize,
            active_process_limit: u32,
            affinity: usize,
            priority_class: u32,
            scheduling_class: u32,
        }
        #[repr(C)]
        struct JobObjectExtendedLimitInformation {
            basic_limit_information: JobObjectBasicLimitInformation,
            io_info: IoCounters,
            process_memory_limit: usize,
            job_memory_limit: usize,
            peak_process_memory_used: usize,
            peak_job_memory_used: usize,
        }
        extern "system" {
            fn CreateJobObjectW(security_attrs: *mut c_void, name: *const u16) -> *mut c_void;
            fn SetInformationJobObject(
                job: *mut c_void,
                info_class: u32,
                info: *const c_void,
                info_len: u32,
            ) -> i32;
            fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
            fn CloseHandle(object: *mut c_void) -> i32;
        }
        // SAFETY: Win32 Job Object creation, extended limit configuration, and assignment to our owned child handle.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            // Normalize every descendant that joins this PTY's job, not just the shell.
            crate::process_power::watch_job(job);
            let mut limit_flags: u32 = 0;
            let mut active_limit: u32 = 0;
            if let Some(limit) = active_process_limit.filter(|&l| l > 0) {
                limit_flags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
                active_limit = limit;
            }
            if allow_breakaway {
                limit_flags |= JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            }
            if limit_flags != 0 {
                let mut info: JobObjectExtendedLimitInformation = std::mem::zeroed();
                info.basic_limit_information.limit_flags = limit_flags;
                info.basic_limit_information.active_process_limit = active_limit;
                if SetInformationJobObject(
                    job,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    (&info as *const JobObjectExtendedLimitInformation).cast::<c_void>(),
                    std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                ) == 0
                {
                    let _ = CloseHandle(job);
                    return None;
                }
            }
            if AssignProcessToJobObject(job, proc_handle) == 0 {
                let _ = CloseHandle(job);
                return None;
            }
            Some(Self { handle: job })
        }
    }

    pub fn terminate(&self) -> bool {
        extern "system" {
            fn TerminateJobObject(job: *mut std::ffi::c_void, exit_code: u32) -> i32;
        }
        // SAFETY: self.handle is a valid Win32 Job Object handle owned by self.
        unsafe { TerminateJobObject(self.handle, 1) != 0 }
    }

    /// Queries `JobObjectBasicProcessIdList` to enumerate all live process IDs inside this PTY's job.
    pub fn list_process_ids(&self) -> Option<Vec<u32>> {
        use std::ffi::c_void;
        const JOB_OBJECT_BASIC_PROCESS_ID_LIST_CLASS: u32 = 3;
        const ERROR_MORE_DATA: u32 = 234;
        extern "system" {
            fn QueryInformationJobObject(
                job: *mut c_void,
                class: u32,
                info: *mut c_void,
                len: u32,
                return_len: *mut u32,
            ) -> i32;
            fn GetLastError() -> u32;
        }
        let mut capacity: usize = 32;
        for _ in 0..6 {
            // Layout: DWORD NumberOfAssignedProcesses, DWORD NumberOfProcessIdsInList, ULONG_PTR ProcessIdList[capacity]
            let header_usize_count = (2 * std::mem::size_of::<u32>()).div_ceil(std::mem::size_of::<usize>());
            let mut buf: Vec<usize> = vec![0usize; header_usize_count + capacity];
            let byte_len = (buf.len() * std::mem::size_of::<usize>()) as u32;
            let mut ret_len: u32 = 0;
            // SAFETY: buf is aligned to usize and has `byte_len` bytes writable for JobObjectBasicProcessIdList.
            let ok = unsafe {
                QueryInformationJobObject(
                    self.handle,
                    JOB_OBJECT_BASIC_PROCESS_ID_LIST_CLASS,
                    buf.as_mut_ptr().cast::<c_void>(),
                    byte_len,
                    &mut ret_len,
                )
            };
            let raw_bytes = buf.as_ptr().cast::<u32>();
            // SAFETY: buf has at least 2 u32s (8 bytes).
            let assigned = unsafe { *raw_bytes } as usize;
            // SAFETY: second u32 is NumberOfProcessIdsInList.
            let in_list = unsafe { *raw_bytes.add(1) } as usize;
            if ok != 0 {
                let count = in_list.min(capacity);
                let mut pids = Vec::with_capacity(count);
                for &val in &buf[header_usize_count..header_usize_count + count] {
                    if let Ok(pid) = u32::try_from(val) {
                        if pid > 0 {
                            pids.push(pid);
                        }
                    }
                }
                return Some(pids);
            }
            // SAFETY: GetLastError returns the calling thread's Win32 error code.
            let err = unsafe { GetLastError() };
            if err == ERROR_MORE_DATA {
                capacity = assigned.max(capacity * 2).min(4096);
                continue;
            }
            return None;
        }
        None
    }
}

#[cfg(windows)]
impl Drop for OwnedWinJobHandle {
    fn drop(&mut self) {
        extern "system" {
            fn CloseHandle(object: *mut std::ffi::c_void) -> i32;
        }
        // SAFETY: self.handle is owned by self and closed once in Drop.
        unsafe {
            let _ = CloseHandle(self.handle);
        }
    }
}

/// Assigns this `orca-terminal-host` process to a process-lifetime kill-on-close Win32 Job Object
/// so an abrupt host/daemon crash reaps all ConPTY descendants automatically without `node-pty`.
#[cfg(windows)]
pub fn assign_current_process_to_kill_on_close_job(allow_breakaway: bool) -> bool {
    use std::ffi::c_void;
    use std::sync::{Mutex, OnceLock};

    static HOST_JOB: OnceLock<Mutex<Option<(OwnedWinJobHandle, bool)>>> = OnceLock::new();
    let slot = HOST_JOB.get_or_init(|| Mutex::new(None));
    let mut guard = slot.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, prev_allow_breakaway)) = guard.as_ref() {
        return allow_breakaway || !*prev_allow_breakaway;
    }

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: u32 = 9;
    const JOB_OBJECT_LIMIT_BREAKAWAY_OK: u32 = 0x0000_0800;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }
    #[repr(C)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }
    #[repr(C)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }
    extern "system" {
        fn CreateJobObjectW(security_attrs: *mut c_void, name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            job: *mut c_void,
            info_class: u32,
            info: *const c_void,
            info_len: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
        fn GetCurrentProcess() -> *mut c_void;
        fn CloseHandle(object: *mut c_void) -> i32;
    }

    // SAFETY: Creates a kill-on-close Win32 Job Object and assigns the current host process to it.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
        if job.is_null() {
            return false;
        }
        let mut info: JobObjectExtendedLimitInformation = std::mem::zeroed();
        info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | if allow_breakaway {
                JOB_OBJECT_LIMIT_BREAKAWAY_OK
            } else {
                0
            };
        if SetInformationJobObject(
            job,
            JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
            (&info as *const JobObjectExtendedLimitInformation).cast::<c_void>(),
            std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
        ) == 0
        {
            let _ = CloseHandle(job);
            return false;
        }
        if AssignProcessToJobObject(job, GetCurrentProcess()) == 0 {
            let _ = CloseHandle(job);
            return false;
        }
        *guard = Some((OwnedWinJobHandle { handle: job }, allow_breakaway));
        true
    }
}

#[cfg(not(windows))]
pub fn assign_current_process_to_kill_on_close_job(_allow_breakaway: bool) -> bool {
    false
}

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
mod tests {
    use super::*;

    #[test]
    fn inspects_current_process() {
        let pid = std::process::id();
        assert!(process_name_for_pid(pid).is_some());
        let start = process_start_identity(pid);
        assert!(start.is_some());
        assert_eq!(start, process_start_identity(pid));
    }
}
