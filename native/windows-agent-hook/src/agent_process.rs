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

/// What an agent's own process looks like.
pub struct AgentImages {
    /// Images only the agent runs as.
    pub native: &'static [&'static str],
    /// Generic runtimes (node, bun) that count only when their command line names an entrypoint:
    /// a short-lived shim on the same runtime would exit with the hook and read as the agent's exit.
    pub runtimes: &'static [&'static str],
    /// Lowercase, backslash-separated fragments of the agent's script path.
    pub entrypoints: &'static [&'static str],
}

/// Walks up from `pid` past wrapper shells to the agent's process, with its creation time. None
/// when an ancestor is gone, was created after its child (a reused PID), or isn't provably the
/// agent: an unknown process would exit on its own and read as the agent's exit, so no identity
/// is safer than a wrong one.
pub fn find_agent(
    pid: u32,
    agent: &AgentImages,
    inspect: impl Fn(u32) -> Option<ProcessInfo>,
    command_line: impl Fn(u32) -> Option<String>,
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
        if is(WRAPPERS) {
            child = parent;
            continue;
        }
        let proven = is(agent.native)
            || (is(agent.runtimes)
                && command_line(parent_pid).is_some_and(|line| {
                    let line = line.to_ascii_lowercase().replace('/', "\\");
                    agent.entrypoints.iter().any(|entry| line.contains(entry))
                }));
        return proven.then_some((parent_pid, parent.created));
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
pub fn capture(agent: &AgentImages) -> Option<String> {
    let query = ffi::Query::resolve()?;
    let (pid, created) = find_agent(
        std::process::id(),
        agent,
        |pid| query.inspect(pid),
        |pid| query.command_line(pid),
    )?;
    identity_json(pid, created)
}

#[cfg(not(windows))]
pub fn capture(_agent: &AgentImages) -> Option<String> {
    None
}

/// Reads only this hook's ancestors, one query-only handle each, never a whole-host process list
/// or another process's memory.
#[cfg(windows)]
mod ffi {
    use super::ProcessInfo;
    use std::ffi::c_void;

    type Handle = *mut c_void;
    type NtQueryInformationProcess = unsafe extern "system" fn(
        process: Handle,
        class: u32,
        information: *mut c_void,
        length: u32,
        returned: *mut u32,
    ) -> i32;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const PROCESS_BASIC_INFORMATION_CLASS: u32 = 0;
    // Windows 8.1+: the kernel copies the command line out; no read of the target's memory.
    const PROCESS_COMMAND_LINE_INFORMATION_CLASS: u32 = 60;
    const NAME_CAPACITY: usize = 1024;
    // A command line is at most 32767 UTF-16 units, after a 16-byte UNICODE_STRING header.
    const COMMAND_LINE_CAPACITY: usize = 32_768 * 2 + 16;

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
    struct UnicodeString {
        length: u16,
        maximum_length: u16,
        buffer: *const u16,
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
        fn GetModuleHandleW(name: *const u16) -> Handle;
        fn GetProcAddress(module: Handle, name: *const u8) -> *mut c_void;
    }

    /// Process queries through ntdll's NtQueryInformationProcess, resolved at run time as its
    /// documentation advises: a static import that failed to bind would stop the loader before
    /// the hook could answer its agent, even outside Orca.
    pub struct Query(NtQueryInformationProcess);

    impl Query {
        pub fn resolve() -> Option<Self> {
            let ntdll: Vec<u16> = "ntdll.dll\0".encode_utf16().collect();
            // SAFETY: both arguments are NUL-terminated; ntdll stays loaded for the process's life.
            unsafe {
                let module = GetModuleHandleW(ntdll.as_ptr());
                if module.is_null() {
                    return None;
                }
                let address = GetProcAddress(module, c"NtQueryInformationProcess".as_ptr().cast());
                (!address.is_null()).then(|| {
                    Query(std::mem::transmute::<*mut c_void, NtQueryInformationProcess>(address))
                })
            }
        }

        pub fn inspect(&self, pid: u32) -> Option<ProcessInfo> {
            self.with_process(pid, |process| unsafe { self.read(process) })
        }

        pub fn command_line(&self, pid: u32) -> Option<String> {
            self.with_process(pid, |process| unsafe { self.read_command_line(process) })
        }

        fn with_process<T>(&self, pid: u32, read: impl FnOnce(Handle) -> Option<T>) -> Option<T> {
            // SAFETY: the handle is checked, used only inside `read`, and closed exactly once.
            unsafe {
                let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if process.is_null() {
                    return None;
                }
                let value = read(process);
                CloseHandle(process);
                value
            }
        }

        unsafe fn read(&self, process: Handle) -> Option<ProcessInfo> {
            let mut basic: ProcessBasicInformation = std::mem::zeroed();
            let status = (self.0)(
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

        unsafe fn read_command_line(&self, process: Handle) -> Option<String> {
            // u64 storage keeps the UNICODE_STRING header aligned.
            let mut buffer = vec![0u64; COMMAND_LINE_CAPACITY / 8];
            let status = (self.0)(
                process,
                PROCESS_COMMAND_LINE_INFORMATION_CLASS,
                buffer.as_mut_ptr().cast(),
                (buffer.len() * 8) as u32,
                std::ptr::null_mut(),
            );
            if status < 0 {
                return None;
            }
            let header = &*(buffer.as_ptr() as *const UnicodeString);
            let start = buffer.as_ptr() as usize;
            let text = header.buffer as usize;
            let units = usize::from(header.length) / 2;
            // The kernel points the text into this buffer; refuse anything else.
            if header.buffer.is_null()
                || text < start + std::mem::size_of::<UnicodeString>()
                || text + units * 2 > start + buffer.len() * 8
            {
                return None;
            }
            Some(String::from_utf16_lossy(std::slice::from_raw_parts(
                header.buffer,
                units,
            )))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{find_agent, identity_json, AgentImages, ProcessInfo};
    use std::collections::HashMap;

    const CLAUDE: AgentImages = AgentImages {
        native: &["claude.exe"],
        runtimes: &["node.exe"],
        entrypoints: &["\\@anthropic-ai\\claude-code"],
    };

    type Table = HashMap<u32, (u32, String, u64, String)>;

    fn table(rows: &[(u32, u32, &str, u64, &str)]) -> Table {
        rows.iter()
            .map(|&(pid, ppid, name, created, line)| {
                (pid, (ppid, name.to_string(), created, line.to_string()))
            })
            .collect()
    }

    fn walk(rows: &Table) -> Option<(u32, u64)> {
        find_agent(
            600,
            &CLAUDE,
            |pid| {
                rows.get(&pid).map(|(ppid, name, created, _)| ProcessInfo {
                    ppid: *ppid,
                    name: name.clone(),
                    created: *created,
                })
            },
            |pid| rows.get(&pid).map(|row| row.3.clone()),
        )
    }

    #[test]
    fn skips_wrapper_shells_to_the_agent_and_refuses_anything_unproven() {
        // claude.exe -> bash.exe (Git Bash launcher) -> bash.exe (fork) -> CMD.EXE -> hook
        let mut rows = table(&[
            (100, 50, "explorer.exe", 1000, ""),
            (200, 100, "claude.exe", 2000, ""),
            (300, 200, "bash.exe", 3000, ""),
            (400, 300, "bash.exe", 4000, ""),
            (500, 400, "CMD.EXE", 5000, ""),
            (600, 500, "orca-agent-hook.exe", 6000, ""),
        ]);
        assert_eq!(walk(&rows), Some((200, 2000)));
        // A shell this hook doesn't know would exit with it and read as the agent's exit.
        rows.insert(500, (400, "nu.exe".into(), 5000, String::new()));
        assert_eq!(walk(&rows), None);
        rows.insert(500, (400, "cmd.exe".into(), 5000, String::new()));
        // Node counts only while it runs Claude's own script, not a hook-launching shim.
        let npm = r#""C:\Program Files\nodejs\node.exe" C:/Users/u/AppData/Roaming/npm/node_modules/@anthropic-ai/claude-code/cli.js"#;
        rows.insert(400, (300, "node.exe".into(), 4000, npm.into()));
        assert_eq!(walk(&rows), Some((400, 4000)));
        rows.insert(400, (300, "node.exe".into(), 4000, "node C:\\tools\\hook-shim.js".into()));
        assert_eq!(walk(&rows), None);
        rows.insert(400, (300, "bash.exe".into(), 4000, String::new()));
        // A parent created after its child holds a PID its real parent left behind.
        rows.insert(200, (100, "claude.exe".into(), 99_999, String::new()));
        assert_eq!(walk(&rows), None);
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
