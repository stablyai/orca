#[cfg(unix)]
mod antigravity_workspace;
#[cfg(unix)]
mod claude_index;
#[cfg(unix)]
mod claude_scan;
#[cfg(unix)]
mod claude_text;
#[cfg(unix)]
mod claude_transcript;
#[cfg(unix)]
mod codex_command;
#[cfg(unix)]
mod ipc;
#[cfg(unix)]
mod opencode;
#[cfg(unix)]
mod opencode2;
#[cfg(unix)]
mod orca_journal;
#[cfg(unix)]
mod parse_cache;
#[cfg(unix)]
mod provider_transcript;
#[cfg(unix)]
mod search_query;
#[cfg(unix)]
mod search_spelling;

#[cfg(unix)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    ipc::run()
}

#[cfg(not(unix))]
fn main() -> std::process::ExitCode {
    eprintln!("The experimental scanner IPC transport requires a Unix host.");
    std::process::ExitCode::FAILURE
}
