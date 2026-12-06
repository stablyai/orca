#[cfg(unix)]
mod connector_replies;
#[cfg(unix)]
mod database_read;
#[cfg(unix)]
mod ipc;
#[cfg(unix)]
mod point_read;
#[cfg(unix)]
mod pr_watch;
#[cfg(unix)]
mod receipt;
#[cfg(unix)]
mod record_snapshot;
#[cfg(unix)]
mod rewind_checkpoints;
#[cfg(unix)]
mod stored_output;

#[cfg(unix)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    ipc::run()
}

#[cfg(not(unix))]
fn main() -> std::process::ExitCode {
    eprintln!("The experimental journal reader IPC transport requires a Unix host.");
    std::process::ExitCode::FAILURE
}
