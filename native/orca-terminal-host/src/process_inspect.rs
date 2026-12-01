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

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn has_child_processes(_pid: u32) -> bool {
    false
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
pub fn foreground_process_name(
    master_fd: Option<RawFd>,
    shell_pid: Option<u32>,
) -> Option<String> {
    if let Some(pgrp) = foreground_pgrp(master_fd) {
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

#[cfg(not(unix))]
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

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn inspects_current_process() {
        let pid = std::process::id();
        assert!(process_name_for_pid(pid).is_some());
    }
}
