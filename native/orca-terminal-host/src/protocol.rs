use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

pub const PROTOCOL_VERSION: u32 = 68;
pub const BINARY_STREAM_FRAMING: &str = "binary-v1";
pub const NOTIFY_PREFIX: &str = "notify_";
pub const DAEMON_EXIT_ENDPOINT_OCCUPIED: i32 = 20;
pub const MAX_TERMINAL_COLS: u16 = 1000;
pub const MAX_TERMINAL_ROWS: u16 = 1000;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelloMessage {
    #[serde(rename = "type")]
    pub msg_type: String,
    pub version: u32,
    pub token: String,
    pub client_id: String,
    pub role: String,
    #[serde(default)]
    pub stream_framing: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonEndpointIdentity {
    pub pid: u32,
    pub started_at_ms: u64,
    pub launch_nonce: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spawner_exec_path: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HelloResponse {
    #[serde(rename = "type")]
    pub msg_type: &'static str,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retryable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub daemon_identity: Option<DaemonEndpointIdentity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream_framing: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visible_projection_snapshots: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resize_model: Option<&'static str>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonPidRecord {
    pub pid: u32,
    pub started_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub launch_nonce: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spawner_exec_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linux_start_ticks: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub boot_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RpcEnvelope {
    pub id: String,
    #[serde(rename = "type")]
    pub req_type: String,
    #[serde(default)]
    pub payload: Value,
}

#[derive(Debug, Serialize)]
pub struct RpcResponseOk {
    pub id: String,
    pub ok: bool,
    pub payload: Value,
}

#[derive(Debug, Serialize)]
pub struct RpcResponseErr {
    pub id: String,
    pub ok: bool,
    pub error: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionEnsureRequest {
    pub claim: Value,
    pub surface: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateOrAttachPayload {
    pub session_id: String,
    pub cols: u16,
    pub rows: u16,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: Option<HashMap<String, String>>,
    #[serde(default)]
    pub env_to_delete: Option<Vec<String>>,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub attach_only: Option<bool>,
    #[serde(default)]
    pub shell_override: Option<String>,
    #[serde(default)]
    pub terminal_shell_args: Option<Vec<String>>,
    #[serde(default)]
    pub terminal_windows_wsl_distro: Option<String>,
    #[serde(default)]
    #[cfg_attr(unix, allow(dead_code))]
    pub terminal_windows_power_shell_implementation: Option<String>,
    #[serde(default)]
    pub launch_agent: Option<String>,
    #[serde(default)]
    pub history_seed: Option<String>,
    #[serde(default)]
    pub history_seed_transfer_id: Option<String>,
    #[serde(default)]
    pub agent_session_ensure: Option<AgentSessionEnsureRequest>,
    /// v68: run this program as the PTY process instead of a shell. `Some(None)` is an explicit
    /// null, which is refused rather than read as "no program".
    #[serde(default, deserialize_with = "deserialize_present")]
    pub program: Option<Option<ProgramLaunch>>,
}

fn deserialize_present<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

impl CreateOrAttachPayload {
    pub fn program_launch(&self) -> Option<&ProgramLaunch> {
        self.program.as_ref().and_then(Option::as_ref)
    }
}

/// One exact program: an argv list, or a prequoted Windows command line.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum ProgramArgs {
    List(Vec<String>),
    CommandLine(String),
}

#[derive(Debug, Clone, Deserialize)]
pub struct ProgramLaunch {
    pub file: String,
    pub args: ProgramArgs,
}

const MAX_PROGRAM_FIELD_LENGTH: usize = 32_768;
// A caller's 256 arguments plus the exec helper's mode, separator and target.
const MAX_PROGRAM_ARGS: usize = 259;
const EXEC_HELPER_NAME: &str = "orca-provider-exec";

/// On POSIX only the packaged exec helper running an absolute file exactly; on Windows an absolute
/// executable. Matches the app's own owner check.
fn is_exact_program(program: &ProgramLaunch) -> bool {
    if cfg!(windows) {
        let bytes = program.file.as_bytes();
        let drive = bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && (bytes[2] == b'\\' || bytes[2] == b'/');
        return drive || program.file.starts_with("\\\\");
    }
    let ProgramArgs::List(args) = &program.args else {
        return false;
    };
    program.file.starts_with('/')
        && program.file.rsplit('/').next() == Some(EXEC_HELPER_NAME)
        && args.len() >= 3
        && args[0] == "--exec-exact"
        && args[1] == "--"
        && args[2].starts_with('/')
}

/// The same wire limits as the app's parser; a program never shares a request with shell inputs.
pub fn validate_program_request(req: &CreateOrAttachPayload) -> Result<(), String> {
    let program = match req.program.as_ref() {
        None => return Ok(()),
        Some(None) => return Err("Invalid program spawn".into()),
        Some(Some(program)) => program,
    };
    // Lengths in UTF-16 units, as the app counts them; NUL can't reach an argv or a path.
    let units = |s: &str| {
        if s.contains('\0') {
            usize::MAX
        } else {
            s.encode_utf16().count()
        }
    };
    let file_ok = !program.file.is_empty() && units(&program.file) <= MAX_PROGRAM_FIELD_LENGTH;
    let args_ok = match &program.args {
        ProgramArgs::CommandLine(line) => units(line) <= MAX_PROGRAM_FIELD_LENGTH,
        ProgramArgs::List(args) => {
            args.len() <= MAX_PROGRAM_ARGS
                && args.iter().all(|a| units(a) <= MAX_PROGRAM_FIELD_LENGTH)
        }
    };
    let shell_inputs = req.command.as_deref().is_some_and(|c| !c.is_empty())
        || req.history_seed.is_some()
        || req.history_seed_transfer_id.is_some()
        || req.agent_session_ensure.is_some();
    if !file_ok || !args_ok || shell_inputs || !is_exact_program(program) {
        return Err("Invalid program spawn".into());
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalModes {
    pub bracketed_paste: bool,
    pub mouse_tracking: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mouse_tracking_mode: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sgr_mouse_mode: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sgr_mouse_pixels_mode: Option<bool>,
    pub application_cursor: bool,
    pub alternate_screen: bool,
    pub kitty_keyboard_flags: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modify_other_keys: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOscLinkRange {
    pub row: usize,
    pub start_col: usize,
    pub end_col: usize,
    pub uri: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSnapshot {
    pub snapshot_ansi: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_escape_tail_ansi: Option<String>,
    pub scrollback_ansi: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub osc_links: Option<Vec<TerminalOscLinkRange>>,
    pub rehydrate_sequences: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_restore_ansi: Option<String>,
    pub cwd: Option<String>,
    pub modes: TerminalModes,
    pub cols: u16,
    pub rows: u16,
    pub scrollback_lines: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_sequence: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeTerminalRowMetadata {
    pub wrapped: bool,
    pub trailing_spaces: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeTerminalProjection {
    pub lines: Vec<String>,
    pub tail_rows: Vec<RuntimeTerminalRowMetadata>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalVisibleProjectionSnapshot {
    pub cols: u16,
    pub rows: u16,
    pub cwd: Option<String>,
    pub modes: TerminalModes,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_title: Option<String>,
    pub visible_projection: RuntimeTerminalProjection,
    pub output_sequence: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub foreground_process: Option<String>,
    pub session_id: String,
    pub incarnation_id: String,
    pub state: &'static str,
    pub shell_state: &'static str,
    pub is_alive: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pane_key: Option<String>,
    pub wsl_distro: Option<String>,
    pub pid: Option<u32>,
    pub cwd: Option<String>,
    pub cols: u16,
    pub rows: u16,
    pub created_at: u64,
    pub agent_session_owners: Vec<Value>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub program_session: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PendingOutputRecord {
    Output { data: String },
    Resize { cols: u16, rows: u16 },
    Clear,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TakePendingOutputResult {
    pub records: Vec<PendingOutputRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drained_records: Option<Vec<PendingOutputRecord>>,
    pub seq: u64,
    pub overflowed: bool,
    pub snapshot: Option<TerminalSnapshot>,
}
