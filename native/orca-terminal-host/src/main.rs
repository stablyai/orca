mod cli;
mod emulator;
mod endpoint;
mod framing;
mod process_inspect;
mod protocol;
mod server;
mod session;

use crate::cli::DaemonArgs;
use crate::endpoint::{write_pid_record, write_secret_file, DaemonListener, EndpointError};
use crate::protocol::{DaemonEndpointIdentity, DaemonPidRecord, DAEMON_EXIT_ENDPOINT_OCCUPIED};
use std::path::Path;
use std::process::ExitCode;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

fn main() -> ExitCode {
    let args = match DaemonArgs::parse_from_env() {
        Ok(a) => a,
        Err(msg) => {
            eprintln!("[orca-terminal-host] {msg}");
            return ExitCode::from(1);
        }
    };

    // Claim endpoint ownership BEFORE writing token/PID files so a competing daemon
    // exiting with code 20 can never clobber a live daemon's auth token.
    let listener = match DaemonListener::bind(&args.socket_path) {
        Ok(l) => l,
        Err(EndpointError::Occupied) => {
            return ExitCode::from(DAEMON_EXIT_ENDPOINT_OCCUPIED as u8);
        }
        Err(EndpointError::Io(err)) => {
            eprintln!("[orca-terminal-host] failed to bind endpoint: {err}");
            return ExitCode::from(1);
        }
    };

    let token = Uuid::new_v4().to_string();
    if let Err(err) = write_secret_file(Path::new(&args.token_path), token.as_bytes()) {
        eprintln!("[orca-terminal-host] failed to write token file: {err}");
        return ExitCode::from(1);
    }

    let started_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let pid = std::process::id();
    let launch_nonce = args
        .launch_nonce
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    if let Some(ref pid_path) = args.pid_path {
        let record = DaemonPidRecord {
            pid,
            started_at_ms,
            entry_path: args.entry_path.clone(),
            app_version: args.app_version.clone(),
            launch_nonce: Some(launch_nonce.clone()),
            spawner_exec_path: args.spawner_exec_path.clone(),
        };
        if let Err(err) = write_pid_record(Path::new(pid_path), &record) {
            eprintln!("[orca-terminal-host] failed to write pid record: {err}");
            return ExitCode::from(1);
        }
    }

    let identity = DaemonEndpointIdentity {
        pid,
        started_at_ms,
        launch_nonce,
        entry_path: args.entry_path,
        app_version: args.app_version,
        spawner_exec_path: args.spawner_exec_path,
    };

    if let Err(err) = server::run_server(listener, token, identity) {
        eprintln!("[orca-terminal-host] server error: {err}");
        return ExitCode::from(1);
    }
    ExitCode::SUCCESS
}
