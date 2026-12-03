mod cli;
mod emulator;
mod endpoint;
mod framing;
mod handover;
mod macos_login_watch;
mod process_inspect;
mod protocol;
mod server;
mod session;
mod spawn_admission;
mod windows_pwsh;

use crate::cli::DaemonArgs;
use crate::endpoint::{write_pid_record, write_secret_file, DaemonListener, EndpointError};
use crate::protocol::{DaemonEndpointIdentity, DaemonPidRecord, DAEMON_EXIT_ENDPOINT_OCCUPIED};
use std::path::Path;
use std::process::ExitCode;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

fn main() -> ExitCode {
    #[cfg(unix)]
    if let Some(code) = maybe_run_send_handover_cli() {
        return code;
    }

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
        let (linux_start_ticks, boot_id) = read_linux_incarnation_evidence();
        let cgroup_unit = if args.fresh_daemon_scope {
            read_linux_cgroup_scope_unit()
        } else {
            None
        };
        let record = DaemonPidRecord {
            pid,
            started_at_ms,
            entry_path: args.entry_path.clone(),
            app_version: args.app_version.clone(),
            launch_nonce: Some(launch_nonce.clone()),
            spawner_exec_path: args.spawner_exec_path.clone(),
            linux_start_ticks,
            boot_id,
            cgroup_unit,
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

    if let Err(err) = server::run_server(
        listener,
        token,
        identity,
        args.login_session_watch,
        args.spawn_admission_enforce,
    ) {
        eprintln!("[orca-terminal-host] server error: {err}");
        return ExitCode::from(1);
    }
    ExitCode::SUCCESS
}

#[cfg(target_os = "linux")]
pub(crate) fn read_linux_cgroup_scope_unit() -> Option<String> {
    let contents = std::fs::read_to_string("/proc/self/cgroup").ok()?;
    for line in contents.lines() {
        let last = line.rsplit('/').next()?.trim();
        if last.starts_with("orca-daemon-") && last.ends_with(".scope") {
            return Some(last.to_string());
        }
    }
    None
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn read_linux_cgroup_scope_unit() -> Option<String> {
    None
}

#[cfg(target_os = "linux")]
pub(crate) fn read_linux_incarnation_evidence() -> (Option<String>, Option<String>) {
    let start_ticks = std::fs::read_to_string("/proc/self/stat")
        .ok()
        .and_then(|stat| {
            let after_comm = stat.rsplit_once(')')?.1;
            // Field 22 (starttime) is index 19 (0-based) in the whitespace-separated fields after ')'.
            after_comm
                .split_whitespace()
                .nth(19)
                .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
                .map(str::to_string)
        });
    let boot_id = std::fs::read_to_string("/proc/sys/kernel/random/boot_id")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    (start_ticks, boot_id)
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn read_linux_incarnation_evidence() -> (Option<String>, Option<String>) {
    (None, None)
}

/// Helper CLI mode (`--send-handover --target-socket <sock> --target-token <tok>`):
/// reads a JSON array of `{ fd, ...HandoverSessionMeta }` from stdin and transfers each inherited
/// Unix PTY master FD over SCM_RIGHTS to the target `orca-terminal-host` daemon.
#[cfg(unix)]
fn maybe_run_send_handover_cli() -> Option<ExitCode> {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    if !argv.iter().any(|a| a == "--send-handover") {
        return None;
    }
    let mut target_socket = String::new();
    let mut target_token = String::new();
    let mut i = 0;
    while i < argv.len() {
        match argv[i].as_str() {
            "--target-socket" if i + 1 < argv.len() => {
                target_socket = argv[i + 1].clone();
                i += 2;
            }
            "--target-token" if i + 1 < argv.len() => {
                target_token = argv[i + 1].clone();
                i += 2;
            }
            _ => i += 1,
        }
    }
    if target_socket.is_empty() || target_token.is_empty() {
        eprintln!("[orca-terminal-host] --send-handover requires --target-socket and --target-token");
        return Some(ExitCode::from(1));
    }
    let mut stdin_buf = String::new();
    if let Err(err) = std::io::Read::read_to_string(&mut std::io::stdin(), &mut stdin_buf) {
        eprintln!("[orca-terminal-host] failed to read handover manifest: {err}");
        return Some(ExitCode::from(1));
    }
    #[derive(serde::Deserialize)]
    struct ManifestItem {
        fd: std::os::fd::RawFd,
        #[serde(flatten)]
        meta: handover::HandoverSessionMeta,
    }
    let parsed: Vec<ManifestItem> = match serde_json::from_str(&stdin_buf) {
        Ok(items) => items,
        Err(err) => {
            eprintln!("[orca-terminal-host] invalid handover manifest JSON: {err}");
            return Some(ExitCode::from(1));
        }
    };
    let items: Vec<(std::os::fd::RawFd, handover::HandoverSessionMeta)> = parsed
        .into_iter()
        .map(|mut it| {
            if it.meta.pid_start_identity.is_none() {
                it.meta.pid_start_identity =
                    it.meta.pid.and_then(process_inspect::process_start_identity);
            }
            (it.fd, it.meta)
        })
        .collect();
    match handover::push_sessions_to_target(&target_socket, &target_token, &items) {
        Ok(sent) => {
            println!("{}", serde_json::json!({ "ok": true, "sent": sent }));
            Some(ExitCode::SUCCESS)
        }
        Err(err) => {
            eprintln!("[orca-terminal-host] handover failed: {err}");
            Some(ExitCode::from(1))
        }
    }
}
