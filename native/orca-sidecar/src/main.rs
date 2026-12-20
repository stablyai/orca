mod canary;
mod file_watch;
mod filter;
#[cfg(target_os = "linux")]
mod linux_inotify;
#[cfg(any(target_os = "macos", test))]
mod macos_path_cache;
#[cfg(target_os = "macos")]
mod macos_shallow_kqueue;
mod protocol;
#[cfg(target_os = "linux")]
mod socket_holders;
mod watcher;
#[cfg(target_os = "windows")]
mod windows_watcher;

use std::env;
use std::process::ExitCode;

fn main() -> ExitCode {
    let subcommand = env::args().nth(1);
    match subcommand.as_deref() {
        None | Some("watch") => match watcher::run_watch_loop() {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("[orca-sidecar] fatal: {err}");
                ExitCode::FAILURE
            }
        },
        #[cfg(target_os = "linux")]
        Some("socket-holders") => match socket_holders::run() {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => ExitCode::FAILURE,
        },
        Some("--version") | Some("-V") => {
            println!("orca-sidecar {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        Some(other) => {
            eprintln!("[orca-sidecar] unknown subcommand: {other}");
            ExitCode::FAILURE
        }
    }
}
