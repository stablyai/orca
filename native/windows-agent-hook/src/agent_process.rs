//! The agent process this hook runs for, as the `agentProcess` identity POSIX hooks send:
//! `{"pid":N,"platform":"win32","startTime":"<creation time, Unix ms>"}`. The host compares
//! startTime with the creation time it reads for the same PID, so a reused PID never passes.

/// Shells an agent may run its hook command through; the agent is the first other ancestor.
const WRAPPERS: &[&str] = &[
    "cmd.exe",
    "bash.exe",
    "sh.exe",
    "dash.exe",
    "zsh.exe",
    "pwsh.exe",
    "powershell.exe",
];
// Git Bash adds a launcher and a forked bash above `bash -c`; a deeper chain is not a hook call.
const MAX_WRAPPERS: usize = 4;

pub struct ProcessEntry {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
}

/// Walks up from `pid` past wrapper shells to the agent, with its creation time (FILETIME
/// ticks). None when an ancestor is gone or was created after its child, i.e. a reused PID.
pub fn find_agent(
    pid: u32,
    entries: &[ProcessEntry],
    created: impl Fn(u32) -> Option<u64>,
) -> Option<(u32, u64)> {
    let mut child = pid;
    let mut child_created = created(child)?;
    for _ in 0..=MAX_WRAPPERS {
        let parent_pid = entries.iter().find(|entry| entry.pid == child)?.ppid;
        // 0 is the idle process and 4 the System process; neither runs agents.
        if parent_pid <= 4 {
            return None;
        }
        let parent = entries.iter().find(|entry| entry.pid == parent_pid)?;
        let parent_created = created(parent_pid)?;
        if parent_created > child_created {
            return None;
        }
        let wrapper = WRAPPERS
            .iter()
            .any(|name| parent.name.eq_ignore_ascii_case(name));
        if !wrapper {
            return Some((parent_pid, parent_created));
        }
        child = parent_pid;
        child_created = parent_created;
    }
    None
}

/// FILETIME ticks (100 ns since 1601) as whole Unix milliseconds, the host reader's unit.
pub fn unix_millis(filetime: u64) -> Option<u64> {
    const UNIX_EPOCH_TICKS: u64 = 116_444_736_000_000_000;
    filetime
        .checked_sub(UNIX_EPOCH_TICKS)
        .map(|ticks| ticks / 10_000)
}

pub fn identity_json(pid: u32, filetime: u64) -> Option<String> {
    let start = unix_millis(filetime)?;
    Some(format!(
        "{{\"pid\":{pid},\"platform\":\"win32\",\"startTime\":\"{start}\"}}"
    ))
}

#[cfg(windows)]
pub fn capture() -> Option<String> {
    let entries = ffi::process_entries()?;
    let (pid, created) = find_agent(std::process::id(), &entries, ffi::creation_time)?;
    identity_json(pid, created)
}

#[cfg(not(windows))]
pub fn capture() -> Option<String> {
    None
}

#[cfg(windows)]
mod ffi {
    use super::ProcessEntry;
    use std::ffi::c_void;

    type Handle = *mut c_void;
    const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;
    const TH32CS_SNAPPROCESS: u32 = 0x2;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const MAX_PATH: usize = 260;

    #[repr(C)]
    struct ProcessEntry32W {
        size: u32,
        usage: u32,
        process_id: u32,
        default_heap_id: usize,
        module_id: u32,
        threads: u32,
        parent_process_id: u32,
        priority_class_base: i32,
        flags: u32,
        exe_file: [u16; MAX_PATH],
    }

    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, process_id: u32) -> Handle;
        fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(access: u32, inherit: i32, process_id: u32) -> Handle;
        fn GetProcessTimes(
            process: Handle,
            creation: *mut FileTime,
            exit: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    pub fn process_entries() -> Option<Vec<ProcessEntry>> {
        // SAFETY: plain Win32 calls; the entry is sized as the API requires and the handle closed once.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return None;
            }
            let mut entry: ProcessEntry32W = std::mem::zeroed();
            entry.size = std::mem::size_of::<ProcessEntry32W>() as u32;
            let mut entries = Vec::with_capacity(512);
            let mut more = Process32FirstW(snapshot, &mut entry) != 0;
            while more {
                let length = entry
                    .exe_file
                    .iter()
                    .position(|&unit| unit == 0)
                    .unwrap_or(MAX_PATH);
                entries.push(ProcessEntry {
                    pid: entry.process_id,
                    ppid: entry.parent_process_id,
                    name: String::from_utf16_lossy(&entry.exe_file[..length]),
                });
                more = Process32NextW(snapshot, &mut entry) != 0;
            }
            CloseHandle(snapshot);
            Some(entries)
        }
    }

    /// The process's creation time in FILETIME ticks, read through a query-only handle.
    pub fn creation_time(pid: u32) -> Option<u64> {
        // SAFETY: plain Win32 calls on a handle this function opens and closes.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let mut creation = FileTime::default();
            let mut exit = FileTime::default();
            let mut kernel = FileTime::default();
            let mut user = FileTime::default();
            let read = GetProcessTimes(process, &mut creation, &mut exit, &mut kernel, &mut user);
            CloseHandle(process);
            (read != 0).then(|| (u64::from(creation.high) << 32) | u64::from(creation.low))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{find_agent, identity_json, ProcessEntry};

    fn entry(pid: u32, ppid: u32, name: &str) -> ProcessEntry {
        ProcessEntry {
            pid,
            ppid,
            name: name.to_string(),
        }
    }

    #[test]
    fn skips_wrapper_shells_to_the_agent_and_rejects_a_reused_parent_pid() {
        // claude.exe -> bash.exe (Git Bash launcher) -> bash.exe (fork) -> CMD.EXE -> hook
        let entries = [
            entry(100, 50, "explorer.exe"),
            entry(200, 100, "claude.exe"),
            entry(300, 200, "bash.exe"),
            entry(400, 300, "bash.exe"),
            entry(500, 400, "CMD.EXE"),
            entry(600, 500, "orca-agent-hook.exe"),
        ];
        let created = |pid: u32| Some(u64::from(pid) * 10);
        assert_eq!(find_agent(600, &entries, created), Some((200, 2000)));
        // A parent created after its child holds a PID its real parent left behind.
        let reused = |pid: u32| Some(if pid == 200 { 99_999 } else { u64::from(pid) * 10 });
        assert_eq!(find_agent(600, &entries, reused), None);
    }

    #[test]
    fn encodes_the_identity_as_unix_milliseconds() {
        // 2024-01-01T00:00:00.123Z plus 4567 sub-millisecond ticks.
        let filetime = 116_444_736_000_000_000 + 1_704_067_200_123 * 10_000 + 4_567;
        assert_eq!(
            identity_json(4242, filetime).as_deref(),
            Some("{\"pid\":4242,\"platform\":\"win32\",\"startTime\":\"1704067200123\"}")
        );
    }
}
