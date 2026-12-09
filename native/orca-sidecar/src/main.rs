mod canary;
mod filter;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod folder_checkpoint;
#[cfg(target_os = "linux")]
mod linux_inotify;
#[cfg(any(target_os = "macos", test))]
mod macos_path_cache;
#[cfg(target_os = "macos")]
mod macos_shallow_kqueue;
mod protocol;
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
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        Some("folder-checkpoint") => match folder_checkpoint::run() {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("{error}");
                ExitCode::FAILURE
            }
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
