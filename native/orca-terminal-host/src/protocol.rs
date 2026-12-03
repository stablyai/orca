use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

pub const PROTOCOL_VERSION: u32 = 67;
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
    /// Unix interactive panes spawn `shellOverride` + `terminalShellArgs` verbatim, so the client
    /// sends its resolved launch plan (login args, startup wrappers, missing-shell fallback).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_shell_launch_plan: Option<bool>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cgroup_unit: Option<String>,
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
    #[serde(default)]
    pub cancel_after_ms: Option<u64>,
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
