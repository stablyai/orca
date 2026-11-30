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
}

#[cfg(target_os = "macos")]
pub fn process_name_for_pid(pid: u32) -> Option<String> {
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

#[cfg(target_os = "linux")]
pub fn process_name_for_pid(pid: u32) -> Option<String> {
    let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
    let trimmed = comm.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn process_name_for_pid(_pid: u32) -> Option<String> {
    None
}

#[cfg(unix)]
pub fn process_exists(pid: u32) -> bool {
    // SAFETY: kill(pid, 0) checks process existence without delivering a signal.
    let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
    if rc == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(not(unix))]
pub fn process_exists(_pid: u32) -> bool {
    false
}

#[cfg(unix)]
pub fn foreground_process_name(master_fd: Option<RawFd>, fallback_pid: Option<u32>) -> Option<String> {
    if let Some(fd) = master_fd {
        // SAFETY: fd is a live PTY master descriptor owned by the session.
        let pgrp = unsafe { libc::tcgetpgrp(fd) };
        if pgrp > 0 {
            if let Some(name) = process_name_for_pid(pgrp as u32) {
                return Some(name);
            }
        }
    }
    fallback_pid.and_then(process_name_for_pid)
}

#[cfg(not(unix))]
pub fn foreground_process_name(_fallback_pid: Option<u32>) -> Option<String> {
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
    fn inspects_current_process() {
        let pid = std::process::id();
        assert!(process_exists(pid));
        assert!(process_name_for_pid(pid).is_some());
    }
}
