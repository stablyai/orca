//! The service process: a pipe server that hands each console-session caller its own SYSTEM agent.

use super::sas::send_sas;
use super::session_launch::{launch_in_session, LaunchedAgent};
use super::win32_handle::OwnedHandle;
use super::{PIPE_NAME, SERVICE_NAME};
use std::ffi::OsString;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::io::FromRawHandle;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use windows::core::HSTRING;
use windows::Win32::Foundation::{LocalFree, ERROR_PIPE_CONNECTED, HANDLE, HLOCAL, WAIT_OBJECT_0};
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
use windows::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
use windows::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId, PIPE_READMODE_BYTE,
    PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows::Win32::System::RemoteDesktop::{ProcessIdToSessionId, WTSGetActiveConsoleSessionId};
use windows::Win32::System::Threading::{
    TerminateProcess, WaitForMultipleObjects, WaitForSingleObject, INFINITE,
};
use windows_service::service::{
    ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus, ServiceType,
};
use windows_service::service_control_handler::{self, ServiceControlHandlerResult};
use windows_service::{define_windows_service, service_dispatcher};

// SYSTEM full control; interactive users may read and write. Remote clients are rejected separately.
const PIPE_SDDL: &str = "D:P(A;;GA;;;SY)(A;;GRGW;;;IU)";
const AGENT_EXIT_GRACE: Duration = Duration::from_secs(3);

define_windows_service!(ffi_service_main, service_main);

pub fn run() -> Result<(), String> {
    service_dispatcher::start(SERVICE_NAME, ffi_service_main).map_err(|e| e.to_string())
}

fn service_main(_arguments: Vec<OsString>) {
    let (stop_tx, stop_rx) = mpsc::channel();
    let Ok(status) =
        service_control_handler::register(SERVICE_NAME, move |control| match control {
            ServiceControl::Stop | ServiceControl::Shutdown => {
                let _ = stop_tx.send(());
                ServiceControlHandlerResult::NoError
            }
            ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
            _ => ServiceControlHandlerResult::NotImplemented,
        })
    else {
        return;
    };
    let report = |state, accepted| {
        let _ = status.set_service_status(ServiceStatus {
            service_type: ServiceType::OWN_PROCESS,
            current_state: state,
            controls_accepted: accepted,
            exit_code: ServiceExitCode::Win32(0),
            checkpoint: 0,
            wait_hint: Duration::default(),
            process_id: None,
        });
    };
    report(
        ServiceState::Running,
        ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN,
    );
    thread::spawn(|| {
        if let Err(error) = accept_loop() {
            eprintln!("topo-desktop-agent service: {error}");
        }
    });
    let _ = stop_rx.recv();
    report(ServiceState::Stopped, ServiceControlAccept::empty());
    // Agents exit on their own once their stdin (held by this process) closes.
    std::process::exit(0);
}

fn accept_loop() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut first = true;
    loop {
        let pipe = create_pipe(first)?;
        first = false;
        // SAFETY: `pipe` is a fresh server instance owned by us.
        if let Err(error) = unsafe { ConnectNamedPipe(pipe.0, None) } {
            // A client that connected between create and connect is still a success.
            if error.code() != ERROR_PIPE_CONNECTED.to_hresult() {
                continue;
            }
        }
        let exe = exe.clone();
        thread::spawn(move || {
            // SAFETY: ownership of the connected pipe moves into the File.
            let file = unsafe { File::from_raw_handle(pipe.into_raw()) };
            if let Err(error) = serve_caller(file, &exe) {
                eprintln!("topo-desktop-agent service: {error}");
            }
        });
    }
}

fn create_pipe(first: bool) -> Result<OwnedHandle, String> {
    let mut descriptor = PSECURITY_DESCRIPTOR::default();
    // SAFETY: SDDL string is static; the descriptor is freed with LocalFree below.
    unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            &HSTRING::from(PIPE_SDDL),
            SDDL_REVISION_1,
            &mut descriptor,
            None,
        )
        .map_err(|e| format!("security descriptor: {e}"))?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            bInheritHandle: false.into(),
        };
        let mut open_mode = PIPE_ACCESS_DUPLEX;
        if first {
            // Fails if anyone squatted the name before the service started.
            open_mode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
        }
        let pipe = CreateNamedPipeW(
            &HSTRING::from(PIPE_NAME),
            open_mode,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            4096,
            4096,
            0,
            Some(&attributes),
        );
        let _ = LocalFree(Some(HLOCAL(descriptor.0)));
        if pipe.is_invalid() {
            return Err(format!(
                "CreateNamedPipeW: {}",
                windows::core::Error::from_win32()
            ));
        }
        Ok(OwnedHandle(pipe))
    }
}

fn serve_caller(pipe: File, exe: &std::path::Path) -> Result<(), String> {
    let session = caller_session(&pipe)?;
    // SAFETY: no preconditions.
    let console = unsafe { WTSGetActiveConsoleSessionId() };
    if session != console {
        return Err(format!(
            "caller session {session} is not the console session {console}"
        ));
    }
    let mut reader = BufReader::new(pipe.try_clone().map_err(|e| e.to_string())?);
    let mut writer = pipe;
    let mut request = String::new();
    reader.read_line(&mut request).map_err(|e| e.to_string())?;
    if request.trim() != "open" {
        return Err(format!("unknown request {request:?}"));
    }
    let agent = match launch_in_session(exe, session) {
        Ok(agent) => agent,
        Err(error) => {
            let reply = serde_json::json!({ "type": "error", "message": error });
            let _ = writeln!(writer, "{reply}");
            return Err(error);
        }
    };
    let LaunchedAgent {
        process,
        sas_event,
        stdin: agent_stdin,
        stdout: agent_stdout,
    } = agent;
    let mut listening = String::new();
    BufReader::new(agent_stdout)
        .read_line(&mut listening)
        .map_err(|e| e.to_string())?;
    if listening.trim().is_empty() {
        let reply =
            serde_json::json!({ "type": "error", "message": "the SYSTEM agent did not start" });
        let _ = writeln!(writer, "{reply}");
        // SAFETY: we own the process handle.
        let _ = unsafe { TerminateProcess(process.0, 1) };
        return Err("agent exited before listening".into());
    }
    writer
        .write_all(listening.as_bytes())
        .map_err(|e| e.to_string())?;

    let process_handle = process.0;
    let watcher = thread::spawn(move || watch_sas(process, sas_event));
    // The caller holds the pipe open for the session's lifetime.
    let mut sink = [0u8; 64];
    while matches!(reader.read(&mut sink), Ok(n) if n > 0) {}
    drop(agent_stdin);
    // SAFETY: the handle stays open until `watcher` (which owns it) returns.
    unsafe {
        if WaitForSingleObject(process_handle, AGENT_EXIT_GRACE.as_millis() as u32) != WAIT_OBJECT_0
        {
            let _ = TerminateProcess(process_handle, 1);
        }
    }
    let _ = watcher.join();
    Ok(())
}

fn watch_sas(process: OwnedHandle, sas_event: OwnedHandle) {
    let handles = [sas_event.0, process.0];
    loop {
        // SAFETY: both handles are owned by this thread for the duration of the wait.
        let woke = unsafe { WaitForMultipleObjects(&handles, false, INFINITE) };
        if woke == WAIT_OBJECT_0 {
            send_sas();
        } else {
            return;
        }
    }
}

fn caller_session(pipe: &File) -> Result<u32, String> {
    use std::os::windows::io::AsRawHandle;
    let mut pid = 0u32;
    let mut session = 0u32;
    // SAFETY: valid connected pipe handle and local out-params.
    unsafe {
        GetNamedPipeClientProcessId(HANDLE(pipe.as_raw_handle()), &mut pid)
            .map_err(|e| format!("GetNamedPipeClientProcessId: {e}"))?;
        ProcessIdToSessionId(pid, &mut session)
            .map_err(|e| format!("ProcessIdToSessionId: {e}"))?;
    }
    Ok(session)
}
