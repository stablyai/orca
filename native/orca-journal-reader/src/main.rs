#[cfg(unix)]
mod bot_quiet_answer;
#[cfg(unix)]
mod connector_replies;
#[cfg(unix)]
mod database_read;
#[cfg(unix)]
mod domain_history;
#[cfg(unix)]
mod fork_prepare;
#[cfg(unix)]
mod ipc;
#[cfg(unix)]
mod journal_item;
#[cfg(unix)]
mod journal_rules;
#[cfg(unix)]
mod legacy_import;
#[cfg(unix)]
mod legacy_proof;
#[cfg(unix)]
mod legacy_restore;
#[cfg(unix)]
mod legacy_storage;
#[cfg(unix)]
mod point_consumers;
#[cfg(unix)]
mod point_continuation;
#[cfg(unix)]
mod point_inputs;
#[cfg(unix)]
mod point_items;
#[cfg(unix)]
mod point_outline;
#[cfg(unix)]
mod point_read;
#[cfg(unix)]
mod point_status_ctx;
#[cfg(unix)]
mod pr_watch;
#[cfg(unix)]
mod reader_timing;
#[cfg(unix)]
mod receipt;
#[cfg(unix)]
mod record_snapshot;
#[cfg(unix)]
mod rewind_checkpoints;
#[cfg(unix)]
mod stored_message_body;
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
