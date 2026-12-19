//! Starts `serve` as SYSTEM inside an interactive session, wired to the service through anonymous pipes.

use super::win32_handle::OwnedHandle;
use std::fs::File;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::path::Path;
use std::sync::Mutex;
use windows::core::{HSTRING, PWSTR};
use windows::Win32::Foundation::{SetHandleInformation, HANDLE, HANDLE_FLAGS, HANDLE_FLAG_INHERIT};
use windows::Win32::Security::{
    DuplicateTokenEx, SecurityImpersonation, SetTokenInformation, TokenPrimary, TokenSessionId,
    SECURITY_ATTRIBUTES, TOKEN_ALL_ACCESS,
};
use windows::Win32::System::Pipes::CreatePipe;
use windows::Win32::System::Threading::{
    CreateEventW, CreateProcessAsUserW, GetCurrentProcess, OpenProcessToken, CREATE_NO_WINDOW,
    CREATE_UNICODE_ENVIRONMENT, PROCESS_INFORMATION, STARTF_USESTDHANDLES, STARTUPINFOW,
};

pub struct LaunchedAgent {
    pub process: OwnedHandle,
    pub sas_event: OwnedHandle,
    pub stdin: File,
    pub stdout: File,
}

// Inheritable handles exist only while one launch runs, so no agent inherits another's pipes.
static LAUNCH: Mutex<()> = Mutex::new(());

pub fn launch_in_session(exe: &Path, session: u32) -> Result<LaunchedAgent, String> {
    let _guard = LAUNCH.lock().unwrap_or_else(|e| e.into_inner());
    let inherit = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: std::ptr::null_mut(),
        bInheritHandle: true.into(),
    };
    // SAFETY: every handle created below is wrapped in OwnedHandle or File and closed on all paths.
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mut token)
            .map_err(|e| format!("OpenProcessToken: {e}"))?;
        let token = OwnedHandle(token);
        let mut primary = HANDLE::default();
        DuplicateTokenEx(
            token.0,
            TOKEN_ALL_ACCESS,
            None,
            SecurityImpersonation,
            TokenPrimary,
            &mut primary,
        )
        .map_err(|e| format!("DuplicateTokenEx: {e}"))?;
        let primary = OwnedHandle(primary);
        SetTokenInformation(
            primary.0,
            TokenSessionId,
            (&session as *const u32).cast(),
            std::mem::size_of::<u32>() as u32,
        )
        .map_err(|e| format!("SetTokenInformation: {e}"))?;

        let (child_stdin, parent_stdin) = pipe(&inherit, false)?;
        let (parent_stdout, child_stdout) = pipe(&inherit, true)?;
        let sas_event = OwnedHandle(
            CreateEventW(Some(&inherit), false, false, None)
                .map_err(|e| format!("CreateEventW: {e}"))?,
        );

        let log = open_agent_log(exe);
        if let Some(log) = &log {
            let _ = SetHandleInformation(
                HANDLE(log.as_raw_handle()),
                HANDLE_FLAG_INHERIT.0,
                HANDLE_FLAG_INHERIT,
            );
        }

        let mut desktop: Vec<u16> = "winsta0\\default\0".encode_utf16().collect();
        let startup = STARTUPINFOW {
            cb: std::mem::size_of::<STARTUPINFOW>() as u32,
            lpDesktop: PWSTR(desktop.as_mut_ptr()),
            dwFlags: STARTF_USESTDHANDLES,
            hStdInput: child_stdin.0,
            hStdOutput: child_stdout.0,
            hStdError: log
                .as_ref()
                .map_or(HANDLE::default(), |log| HANDLE(log.as_raw_handle())),
            ..Default::default()
        };
        let mut command: Vec<u16> = format!(
            "\"{}\" serve --mode system --sas-event {}\0",
            exe.display(),
            sas_event.0 .0 as usize
        )
        .encode_utf16()
        .collect();
        let mut info = PROCESS_INFORMATION::default();
        CreateProcessAsUserW(
            Some(primary.0),
            &HSTRING::from(exe.as_os_str()),
            Some(PWSTR(command.as_mut_ptr())),
            None,
            None,
            true,
            CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT,
            None,
            None,
            &startup,
            &mut info,
        )
        .map_err(|e| format!("CreateProcessAsUserW: {e}"))?;
        drop(OwnedHandle(info.hThread));
        drop(child_stdin);
        drop(child_stdout);
        Ok(LaunchedAgent {
            process: OwnedHandle(info.hProcess),
            sas_event,
            stdin: File::from_raw_handle(parent_stdin.into_raw()),
            stdout: File::from_raw_handle(parent_stdout.into_raw()),
        })
    }
}

/// Last session's stderr, next to the admin-only install copy so no user can plant a link there.
fn open_agent_log(exe: &Path) -> Option<File> {
    File::create(exe.parent()?.join("agent.log")).ok()
}

/// Returns (read, write); the parent's end is made non-inheritable.
unsafe fn pipe(
    inherit: &SECURITY_ATTRIBUTES,
    parent_reads: bool,
) -> Result<(OwnedHandle, OwnedHandle), String> {
    let mut read = HANDLE::default();
    let mut write = HANDLE::default();
    CreatePipe(&mut read, &mut write, Some(inherit), 0).map_err(|e| format!("CreatePipe: {e}"))?;
    let (read, write) = (OwnedHandle(read), OwnedHandle(write));
    let parent = if parent_reads { read.0 } else { write.0 };
    SetHandleInformation(parent, HANDLE_FLAG_INHERIT.0, HANDLE_FLAGS(0))
        .map_err(|e| format!("SetHandleInformation: {e}"))?;
    Ok((read, write))
}
