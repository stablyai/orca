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

pub struct ProcessInfo {
    pub ppid: u32,
    /// Image file name, e.g. `claude.exe`.
    pub name: String,
    /// Creation time in FILETIME ticks.
    pub created: u64,
}

/// Walks up from `pid` past wrapper shells to a process whose image is one of `agents`, with
/// its creation time. None when an ancestor is gone, was created after its child (a reused
/// PID), or isn't an agent image: an unknown shell would exit with the hook and read as the
/// agent's exit, so no identity is safer than a wrong one.
pub fn find_agent(
    pid: u32,
    agents: &[&str],
    inspect: impl Fn(u32) -> Option<ProcessInfo>,
) -> Option<(u32, u64)> {
    let mut child = inspect(pid)?;
    for _ in 0..=MAX_WRAPPERS {
        let parent_pid = child.ppid;
        // 0 is the idle process and 4 the System process; neither runs agents.
        if parent_pid <= 4 {
            return None;
        }
        let parent = inspect(parent_pid)?;
        if parent.created > child.created {
            return None;
        }
        let is = |names: &[&str]| names.iter().any(|name| parent.name.eq_ignore_ascii_case(name));
        if !is(WRAPPERS) {
            return is(agents).then_some((parent_pid, parent.created));
        }
        child = parent;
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
pub fn capture(agents: &[&str]) -> Option<String> {
    let (pid, created) = find_agent(std::process::id(), agents, ffi::inspect)?;
    identity_json(pid, created)
}

#[cfg(not(windows))]
pub fn capture(_agents: &[&str]) -> Option<String> {
    None
}

/// Reads only this hook's ancestors, one query-only handle each, never a whole-host process list.
#[cfg(windows)]
mod ffi {
    use super::ProcessInfo;
    use std::ffi::c_void;

    type Handle = *mut c_void;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const PROCESS_BASIC_INFORMATION_CLASS: u32 = 0;
    const NAME_CAPACITY: usize = 1024;

    #[repr(C)]
    struct ProcessBasicInformation {
        exit_status: i32,
        peb_base_address: *mut c_void,
        affinity_mask: usize,
        base_priority: i32,
        unique_process_id: usize,
        inherited_from_unique_process_id: usize,
    }

    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, process_id: u32) -> Handle;
        fn GetProcessTimes(
            process: Handle,
            creation: *mut FileTime,
            exit: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
        fn QueryFullProcessImageNameW(
            process: Handle,
            flags: u32,
            name: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQueryInformationProcess(
            process: Handle,
            class: u32,
            information: *mut c_void,
            length: u32,
            returned: *mut u32,
        ) -> i32;
    }

    pub fn inspect(pid: u32) -> Option<ProcessInfo> {
        // SAFETY: plain Win32 calls with correctly sized out-buffers on a handle opened and closed here.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let info = read(process);
            CloseHandle(process);
            info
        }
    }

    unsafe fn read(process: Handle) -> Option<ProcessInfo> {
        let mut basic: ProcessBasicInformation = std::mem::zeroed();
        let status = NtQueryInformationProcess(
            process,
            PROCESS_BASIC_INFORMATION_CLASS,
            (&mut basic as *mut ProcessBasicInformation).cast(),
            std::mem::size_of::<ProcessBasicInformation>() as u32,
            std::ptr::null_mut(),
        );
        if status < 0 {
            return None;
        }
        let (mut creation, mut exit, mut kernel, mut user) = (
            FileTime::default(),
            FileTime::default(),
            FileTime::default(),
            FileTime::default(),
        );
        if GetProcessTimes(process, &mut creation, &mut exit, &mut kernel, &mut user) == 0 {
            return None;
        }
        let mut name = [0u16; NAME_CAPACITY];
        let mut length = NAME_CAPACITY as u32;
        if QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut length) == 0 {
            return None;
        }
        let path = String::from_utf16_lossy(&name[..length as usize]);
        Some(ProcessInfo {
            ppid: u32::try_from(basic.inherited_from_unique_process_id).ok()?,
            name: path.rsplit(['\\', '/']).next().unwrap_or_default().to_string(),
            created: (u64::from(creation.high) << 32) | u64::from(creation.low),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{find_agent, identity_json, ProcessInfo};
    use std::collections::HashMap;

    fn table(rows: &[(u32, u32, &str, u64)]) -> HashMap<u32, (u32, String, u64)> {
        rows.iter()
            .map(|&(pid, ppid, name, created)| (pid, (ppid, name.to_string(), created)))
            .collect()
    }

    fn walk(rows: &HashMap<u32, (u32, String, u64)>, agents: &[&str]) -> Option<(u32, u64)> {
        find_agent(600, agents, |pid| {
            rows.get(&pid).map(|(ppid, name, created)| ProcessInfo {
                ppid: *ppid,
                name: name.clone(),
                created: *created,
            })
        })
    }

    #[test]
    fn skips_wrapper_shells_to_the_agent_and_refuses_anything_else() {
        // claude.exe -> bash.exe (Git Bash launcher) -> bash.exe (fork) -> CMD.EXE -> hook
        let mut rows = table(&[
            (100, 50, "explorer.exe", 1000),
            (200, 100, "claude.exe", 2000),
            (300, 200, "bash.exe", 3000),
            (400, 300, "bash.exe", 4000),
            (500, 400, "CMD.EXE", 5000),
            (600, 500, "orca-agent-hook.exe", 6000),
        ]);
        assert_eq!(walk(&rows, &["claude.exe"]), Some((200, 2000)));
        // A shell this hook doesn't know would exit with it and read as the agent's exit.
        rows.insert(500, (400, "nu.exe".to_string(), 5000));
        assert_eq!(walk(&rows, &["claude.exe"]), None);
        rows.insert(500, (400, "cmd.exe".to_string(), 5000));
        // A parent created after its child holds a PID its real parent left behind.
        rows.insert(200, (100, "claude.exe".to_string(), 99_999));
        assert_eq!(walk(&rows, &["claude.exe"]), None);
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
