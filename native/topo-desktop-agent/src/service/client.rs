use super::PIPE_NAME;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::os::windows::io::AsRawHandle;
use windows::core::HSTRING;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::Pipes::{GetNamedPipeServerProcessId, WaitNamedPipeW};
use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;

const ERROR_PIPE_BUSY: i32 = 231;
const PIPE_WAIT_MS: u32 = 2_000;

/// An agent the service launched for us; it lives as long as `_pipe`.
pub struct Lease {
    _pipe: File,
    pub listening: serde_json::Value,
}

/// `None` when no service is installed (or reachable), so the caller serves in user mode.
pub fn open() -> Result<Option<Lease>, String> {
    let Some(pipe) = connect() else {
        return Ok(None);
    };
    if !served_by_service(&pipe) {
        return Err("the desktop agent pipe is not owned by a Windows service".into());
    }
    let mut writer = pipe.try_clone().map_err(|e| e.to_string())?;
    writer.write_all(b"open\n").map_err(|e| e.to_string())?;
    let mut line = String::new();
    BufReader::new(pipe.try_clone().map_err(|e| e.to_string())?)
        .read_line(&mut line)
        .map_err(|e| e.to_string())?;
    let listening: serde_json::Value = serde_json::from_str(line.trim())
        .map_err(|_| "the desktop agent service did not answer".to_string())?;
    if listening["type"] == "error" {
        return Err(listening["message"]
            .as_str()
            .unwrap_or("service error")
            .to_string());
    }
    Ok(Some(Lease {
        _pipe: pipe,
        listening,
    }))
}

fn connect() -> Option<File> {
    for _ in 0..3 {
        match OpenOptions::new().read(true).write(true).open(PIPE_NAME) {
            Ok(file) => return Some(file),
            Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                // SAFETY: plain Win32 wait on a pipe name.
                let _ = unsafe { WaitNamedPipeW(&HSTRING::from(PIPE_NAME), PIPE_WAIT_MS) };
            }
            Err(_) => return None,
        }
    }
    None
}

/// Only services run in session 0, so a user process squatting the pipe name fails this check.
fn served_by_service(pipe: &File) -> bool {
    let handle = HANDLE(pipe.as_raw_handle());
    let mut pid = 0u32;
    let mut session = u32::MAX;
    // SAFETY: `handle` is a live client pipe handle; out-params are valid locals.
    unsafe {
        GetNamedPipeServerProcessId(handle, &mut pid).is_ok()
            && ProcessIdToSessionId(pid, &mut session).is_ok()
            && session == 0
    }
}
