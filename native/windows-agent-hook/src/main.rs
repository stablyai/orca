//! Orca's native Windows agent hook, registered as `orca-agent-hook.exe <agent>`: answers
//! the agent's reply, then posts the hook payload to Orca's loopback listener and waits for
//! the reply, so status events arrive in the order the agent emitted them.
//!
//! Why native: the `.cmd` form costs a cmd.exe start (plus the user's AutoRun) and
//! a curl.exe start on every event, and only an executable runs the same way under
//! Git Bash, PowerShell, and a direct CreateProcess (#20913). The `claude` contract
//! mirrors the managed Windows script in src/main/claude/hooks/hook-script.ts. The `antigravity`
//! contract replaces the Electron-as-Node reader that src/main/antigravity/hooks/hook-script.ts
//! falls back to; that script prints agy's reply and discards this program's stdout.
//! `claude-statusline <file>` only captures stdin for src/main/claude/hooks/statusline-script.ts.

mod agent_process;
mod bounded_stdin;
mod plugin_copy;

use agent_process::AgentImages;
use bounded_stdin::{read_json_payload, Limits};
use std::env;
use std::ffi::OsString;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

// Same caps as the curl form's `--connect-timeout 0.5 --max-time 1.5`.
const CONNECT_TIMEOUT: Duration = Duration::from_millis(500);
const TOTAL_TIMEOUT: Duration = Duration::from_millis(1500);
// Whole-process ceiling for Claude, Antigravity and statusline; covers stuck files, stdin, listener and stdout.
const DEFAULT_PROCESS_LIMIT: Duration = Duration::from_secs(8);
// Leaves room for the late report and exit before `exit_after` terminates the process.
const POST_STDIN_HEADROOM_MS: u64 = 400;
const LATE_REPORT_TIMEOUT: Duration = Duration::from_millis(200);
const START_LATE_THRESHOLD: Duration = Duration::from_secs(3);
const ENDPOINT_FILE_BYTE_LIMIT: u64 = 64 * 1024;
// Same cap as src/shared/agent-hook-listener/request-body.ts HOOK_REQUEST_MAX_BYTES.
const REQUEST_BYTE_LIMIT: usize = 1280 * 1024;
// agy writes its payload at spawn and kills the hook at 10 s, so stdin plus the post must
// stay far below that even when a loaded host delays this process (#41298).
const HELD_OPEN_STDIN_LIMITS: Limits = Limits {
    first_byte: Duration::from_millis(2000),
    idle: Duration::from_millis(1000),
    total: Duration::from_millis(3000),
    max_bytes: REQUEST_BYTE_LIMIT,
};
// Claude kills the hook at 10 s (#37852). Only `total` cuts a read short: a lost Stop leaves the
// pane working. No byte cap, because an early exit fails Claude's write of a large payload.
const CLAUDE_STDIN_LIMITS: Limits = Limits {
    first_byte: Duration::from_secs(6),
    idle: Duration::from_secs(6),
    total: Duration::from_secs(6),
    max_bytes: usize::MAX,
};

// Tells a calling script this build owned stdin; older builds exit 0 for a command they don't
// know, so the script falls back to its own reader. Matches windows-native-hook-executable.ts.
const HANDLED_EXIT_CODE: i32 = 17;

/// What one agent's hooks report under, and which of its env vars veto reporting.
struct Agent {
    source: &'static str,
    /// Printed before any other work; empty when the calling script answers the agent.
    reply: &'static [u8],
    /// Set means the event is not this pane's to report: exit without owning stdin.
    exit_vars: &'static [&'static str],
    /// Same veto when the env var holds exactly this value.
    exit_values: &'static [(&'static str, &'static str)],
    /// The caller may hold stdin open after writing one JSON value.
    stdin_limits: &'static Limits,
    /// The env var naming the event, posted as `hook_event_name`.
    event_var: Option<&'static str>,
    /// Seen only by the calling script; agent hosts that run the exe directly get 0.
    exit_code: i32,
    /// How the agent's own process is recognized; anything else first above the shells yields no identity.
    images: AgentImages,
    /// Refill pane identity from the aliases, as the agent's managed script does (#33286).
    restores_scrubbed_identity: bool,
}

/// Canonical pane identity names and the aliases CLAUDE_CODE_SUBPROCESS_ENV_SCRUB keeps; see
/// src/shared/agent-hook-listener/transport/agent-hook-scrub-safe-env.ts.
const PANE_KEY: [&str; 2] = ["ORCA_PANE_KEY", "ORCA_AGENT_PANE"];
const LAUNCH_TOKEN: [&str; 2] = ["ORCA_AGENT_LAUNCH_TOKEN", "ORCA_AGENT_LAUNCH"];

// Why first: Claude-compatible permission hooks fail closed on empty stdout (#14818).
const CLAUDE_REPLY: &[u8] = b"{}\r\n";

fn agent(name: &str) -> Option<Agent> {
    match name {
        "claude" => Some(Agent {
            source: "claude",
            // Background sessions inherit pane env (#9236, #41084); Grok/Devin replay Claude hooks.
            // Exit before draining: callers may hold stdin open indefinitely (#24907).
            exit_vars: &[
                "CLAUDE_JOB_DIR",
                "CODEBUDDY_JOB_DIR",
                "GROK_HOOK_EVENT",
                "DEVIN_PROJECT_DIR",
            ],
            // A VS Code extension session can inherit the launching Orca pane's hook credentials.
            exit_values: &[
                ("CLAUDE_CODE_ENTRYPOINT", "claude-vscode"),
                ("CODEBUDDY_SESSION_KIND", "bg"),
            ],
            reply: CLAUDE_REPLY,
            stdin_limits: &CLAUDE_STDIN_LIMITS,
            event_var: None,
            exit_code: 0,
            // Native installs run claude.exe; npm and bun installs run Claude Code's package script.
            images: AgentImages {
                native: &["claude.exe"],
                runtimes: &["node.exe", "bun.exe"],
                entrypoints: &["\\@anthropic-ai\\claude-code"],
            },
            restores_scrubbed_identity: true,
        }),
        "antigravity" => Some(Agent {
            source: "antigravity",
            reply: b"",
            exit_vars: &[],
            exit_values: &[],
            stdin_limits: &HELD_OPEN_STDIN_LIMITS,
            event_var: Some("ORCA_ANTIGRAVITY_EVENT"),
            exit_code: HANDLED_EXIT_CODE,
            images: AgentImages {
                native: &["agy.exe"],
                runtimes: &[],
                entrypoints: &[],
            },
            // Like its script: a nested agy must not claim a scrubbed Claude pane.
            restores_scrubbed_identity: false,
        }),
        _ => None,
    }
}

struct LateState {
    source: String,
    port: String,
    token: String,
    stage: &'static str,
    reported: bool,
}

#[derive(Clone)]
struct Watchdog {
    deadline: Instant,
    state: Arc<Mutex<LateState>>,
}

impl Watchdog {
    fn new(source: &str, deadline: Instant) -> Self {
        Self {
            deadline,
            state: Arc::new(Mutex::new(LateState {
                source: source.to_string(),
                port: var("ORCA_AGENT_HOOK_PORT"),
                token: var("ORCA_AGENT_HOOK_TOKEN"),
                stage: "files",
                reported: false,
            })),
        }
    }

    fn set_coordinates(&self, port: &str, token: &str) {
        if let Ok(mut s) = self.state.lock() {
            s.port = port.to_string();
            s.token = token.to_string();
        }
    }

    fn set_stage(&self, stage: &'static str) {
        if let Ok(mut s) = self.state.lock() {
            s.stage = stage;
        }
    }

    fn report(&self, explicit_stage: Option<&'static str>) {
        let target = self.state.lock().ok().and_then(|mut s| {
            if s.reported || s.source.is_empty() || s.port.is_empty() || s.token.is_empty() {
                return None;
            }
            s.reported = true;
            Some((s.source.clone(), s.port.clone(), s.token.clone(), explicit_stage.unwrap_or(s.stage)))
        });
        if let Some((source, port, token, stage)) = target {
            report_late(&source, &port, &token, stage);
        }
    }
}

/// Bounds the whole process — stuck files, stdin, listener, or stdout — to limit plus at most 0.2 s
/// (at the limit, connecting and writing the late report together get a 200 ms budget before exit).
fn exit_after(deadline: Instant, code: i32, watchdog: Option<Watchdog>) {
    thread::spawn(move || {
        if let Some(wait) = deadline.checked_duration_since(Instant::now()) {
            thread::sleep(wait);
        }
        if let Some(watchdog) = watchdog {
            watchdog.report(None);
        }
        std::process::exit(code);
    });
}

fn is_safe_segment(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

#[derive(Debug, Eq, PartialEq)]
enum PostOutcome {
    Done,
    TimedOut,
    Failed,
}

fn main() {
    let started_at = Instant::now();
    let started_unix_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok());
    let mut args = env::args_os().skip(1);
    let command = args.next();
    if command.as_deref().is_some_and(|name| name == "post") {
        let Some(source) = args.next() else {
            // Plain `post` is the startup check proving this build supports the command.
            std::process::exit(HANDLED_EXIT_CODE);
        };
        let Some(source) = source.to_str().filter(|value| is_safe_segment(value)) else {
            std::process::exit(0);
        };
        let Some(limit_ms) = args.next().and_then(|v| v.to_str()?.parse::<u64>().ok()).filter(|&ms| ms > 0) else {
            std::process::exit(0);
        };
        let extra_args: Vec<String> = args.map(|v| v.to_string_lossy().into_owned()).collect();
        let deadline = started_at + Duration::from_millis(limit_ms);
        let watchdog = Watchdog::new(source, deadline);
        exit_after(deadline, HANDLED_EXIT_CODE, Some(watchdog.clone()));
        std::process::exit(run_post(source, limit_ms, &extra_args, started_at, &watchdog));
    }
    if command.as_deref().is_some_and(|name| name == "claude-statusline") {
        exit_after(started_at + DEFAULT_PROCESS_LIMIT, HANDLED_EXIT_CODE, None);
        capture_claude_statusline(args.next());
        std::process::exit(HANDLED_EXIT_CODE);
    }
    let agent = command.and_then(|name| agent(name.to_str()?));
    let reply = agent.as_ref().map_or(CLAUDE_REPLY, |agent| agent.reply);
    let exit_code = agent.as_ref().map_or(0, |agent| agent.exit_code);
    // Apply env vetoes and pane check before arming a reportable watchdog or opening any file.
    let admitted = agent.filter(|a| {
        !vetoes_reporting(a, var) && !identity_value(PANE_KEY, a.restores_scrubbed_identity, var).is_empty()
    });
    let deadline = started_at + DEFAULT_PROCESS_LIMIT;
    let watchdog = admitted.as_ref().map(|a| Watchdog::new(a.source, deadline));
    exit_after(deadline, exit_code, watchdog.clone());
    if !reply.is_empty() {
        let mut stdout = io::stdout();
        let _ = stdout.write_all(reply);
        let _ = stdout.flush();
    }
    // Why no stdin for an unknown agent: a newer Orca may register one this copy predates.
    if let (Some(agent), Some(watchdog)) = (admitted, watchdog) {
        run(&agent, &watchdog, started_unix_ms);
    }
    // Why never a failure code: a hook failure must never block or fail the agent's tool call.
    std::process::exit(exit_code);
}

/// Writes stdin to `file`, or nothing when a limit cut the payload short.
fn capture_claude_statusline(file: Option<OsString>) {
    if let Some(file) = file {
        let payload = read_json_payload(&HELD_OPEN_STDIN_LIMITS);
        if payload.complete && !payload.oversized {
            let _ = fs::write(file, payload.bytes);
        }
    }
}

fn coord(endpoint: &str, key: &str) -> String {
    endpoint_value(endpoint, key).unwrap_or_else(|| var(key))
}

fn common_form<'a>(pane_key: String, launch_token: String, endpoint: &str) -> Vec<(&'a str, String)> {
    vec![
        ("paneKey", pane_key),
        ("tabId", var("ORCA_TAB_ID")),
        ("launchToken", launch_token),
        ("worktreeId", var("ORCA_WORKTREE_ID")),
        ("env", coord(endpoint, "ORCA_AGENT_HOOK_ENV")),
        ("version", coord(endpoint, "ORCA_AGENT_HOOK_VERSION")),
    ]
}

fn run(agent: &Agent, watchdog: &Watchdog, started_unix_ms: Option<u64>) {
    let Some((pane_key, endpoint, port, token)) =
        admit_and_load_coordinates(agent, var, read_endpoint_file)
    else {
        return;
    };
    watchdog.set_coordinates(&port, &token);
    if plugin_copy::stands_down(var, |path| fs::read(path).unwrap_or_default()) {
        return;
    }
    watchdog.set_stage("input");
    // Without an event var only the payload names the event, so a cut-off one reports nothing.
    let has_event_var = agent.event_var.is_some();
    let (payload, input_cut_off) = match read_json_payload(agent.stdin_limits) {
        p if p.oversized && p.complete => return,
        p if p.oversized => {
            watchdog.report(Some("input"));
            return;
        }
        p if has_event_var && p.bytes.iter().all(u8::is_ascii_whitespace) => (b"{}".to_vec(), !p.complete),
        p if has_event_var || p.complete => (p.bytes, !p.complete),
        _ => {
            watchdog.report(Some("input"));
            return;
        }
    };
    let mut form = common_form(pane_key, identity_value(LAUNCH_TOKEN, agent.restores_scrubbed_identity, var), &endpoint);
    if let Some(event_var) = agent.event_var {
        form.push(("hook_event_name", var(event_var)));
    }
    // Lets the host tell this agent's exit, or a process that reused its PID, from a live owner.
    let (identity, self_created) = agent_process::capture(&agent.images);
    watchdog.set_stage("listener");
    let outcome = post(agent.source, &port, &token, &form, &payload, identity.as_deref(), watchdog.deadline);
    if input_cut_off {
        watchdog.report(Some("input"));
    } else if outcome == PostOutcome::TimedOut {
        watchdog.report(Some("listener"));
    } else if outcome == PostOutcome::Done
        && self_created
            .zip(started_unix_ms)
            .and_then(|(c, m)| agent_process::age_since_filetime(c, m))
            .is_some_and(|delay| delay > START_LATE_THRESHOLD)
    {
        watchdog.report(Some("start"));
    }
}

/// Replaces the curl step for managed scripts: loads coordinates, reads bounded stdin, and posts.
fn run_post(source: &str, limit_ms: u64, extra_args: &[String], started_at: Instant, watchdog: &Watchdog) -> i32 {
    let endpoint = read_endpoint_file();
    let (port, token) = (coord(&endpoint, "ORCA_AGENT_HOOK_PORT"), coord(&endpoint, "ORCA_AGENT_HOOK_TOKEN"));
    // Without coordinates exit 0 and leave stdin unread so the script can fall back cleanly.
    if port.is_empty() || token.is_empty() {
        return 0;
    }
    watchdog.set_coordinates(&port, &token);
    watchdog.set_stage("input");
    let (mut extra_fields, mut payload_env) = (Vec::new(), None);
    for arg in extra_args {
        if let Some((field, env_name)) = arg.split_once('=').filter(|(f, e)| is_safe_segment(f) && !e.is_empty()) {
            if field == "payload" {
                payload_env = Some(env_name);
            } else {
                extra_fields.push((field, var(env_name)));
            }
        }
    }
    let budget = (started_at + Duration::from_millis(limit_ms.saturating_sub(POST_STDIN_HEADROOM_MS)))
        .saturating_duration_since(Instant::now());
    let stdin_payload = read_json_payload(&Limits {
        first_byte: budget,
        idle: budget,
        total: budget,
        max_bytes: REQUEST_BYTE_LIMIT,
    });
    let payload = match payload_env {
        Some(env_name) => var(env_name).into_bytes(),
        None if !stdin_payload.complete => {
            watchdog.report(Some("input"));
            return HANDLED_EXIT_CODE;
        }
        None if stdin_payload.oversized => return HANDLED_EXIT_CODE,
        None => stdin_payload.bytes,
    };
    let restores_scrubbed = source == "claude";
    let mut form = common_form(
        identity_value(PANE_KEY, restores_scrubbed, var),
        identity_value(LAUNCH_TOKEN, restores_scrubbed, var),
        &endpoint,
    );
    form.extend(extra_fields);
    watchdog.set_stage("listener");
    if post(source, &port, &token, &form, &payload, None, watchdog.deadline) == PostOutcome::TimedOut {
        watchdog.report(Some("listener"));
    }
    HANDLED_EXIT_CODE
}

/// Admits only non-vetoed events with pane identity before opening any endpoint file or reading stdin.
fn admit_and_load_coordinates(
    agent: &Agent,
    lookup: impl Fn(&str) -> String,
    read_endpoint: impl FnOnce() -> String,
) -> Option<(String, String, String, String)> {
    if vetoes_reporting(agent, &lookup) {
        return None;
    }
    let pane_key = identity_value(PANE_KEY, agent.restores_scrubbed_identity, &lookup);
    // Why (#11549): outside an Orca pane exit before opening any endpoint file or reading stdin.
    if pane_key.is_empty() {
        return None;
    }
    // Why: refresh the listener coordinates for terminals that survived an Orca restart.
    let endpoint = read_endpoint();
    let coordinate = |key: &str| endpoint_value(&endpoint, key).unwrap_or_else(|| lookup(key));
    let port = coordinate("ORCA_AGENT_HOOK_PORT");
    let token = coordinate("ORCA_AGENT_HOOK_TOKEN");
    if port.is_empty() || token.is_empty() {
        return None;
    }
    Some((pane_key, endpoint, port, token))
}

fn var(name: &str) -> String {
    env::var_os(name)
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn vetoes_reporting(agent: &Agent, lookup: impl Fn(&str) -> String) -> bool {
    agent.exit_vars.iter().any(|name| !lookup(name).is_empty())
        || agent.exit_values.iter().any(|(name, value)| lookup(name) == *value)
}

/// The canonical value, else (when restoring) its alias, as the script prologue does.
fn identity_value(
    [name, alias]: [&str; 2],
    restores_scrubbed: bool,
    lookup: impl Fn(&str) -> String,
) -> String {
    let value = lookup(name);
    if value.is_empty() && restores_scrubbed {
        lookup(alias)
    } else {
        value
    }
}

/// The file src/shared/agent-hook-listener/transport/endpoint-publication.ts writes, or "" if unreadable.
fn read_endpoint_file() -> String {
    let mut text = String::new();
    let read = File::open(var("ORCA_AGENT_HOOK_ENDPOINT")).and_then(|file| {
        file.take(ENDPOINT_FILE_BYTE_LIMIT)
            .read_to_string(&mut text)
    });
    if read.is_err() {
        text.clear();
    }
    text
}

/// The last `set KEY=VALUE` for `key`, as `call` would leave it; `lines` strips the CRLF.
fn endpoint_value(text: &str, key: &str) -> Option<String> {
    text.lines().rev().find_map(|line| {
        let assignment = line
            .get(..4)
            .filter(|prefix| prefix.eq_ignore_ascii_case("set "))
            .and(line.get(4..))?;
        let (name, value) = assignment.split_once('=')?;
        (name == key).then(|| value.to_string())
    })
}

fn http_request(path: &str, port: u16, token: &str, body: &[u8]) -> Vec<u8> {
    let mut request = format!(
        "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\
         Content-Type: application/x-www-form-urlencoded\r\n\
         X-Orca-Agent-Hook-Token: {token}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    request.extend_from_slice(body);
    request
}

fn parse_endpoint(port: &str, token: &str) -> Option<u16> {
    let port = port.parse::<u16>().ok()?;
    // A header value cannot carry control characters; such a token never authenticates anyway.
    let valid_token = !token.is_empty() && !token.bytes().any(|b| b < 0x20 || b == 0x7f);
    (port != 0 && valid_token).then_some(port)
}

fn is_safe_request_path(value: &str) -> bool {
    value.starts_with('/')
        && !value.starts_with("//")
        && value.bytes().all(|b| b.is_ascii_graphic() && !matches!(b, b'?' | b'#' | b'\\'))
}

fn hook_path(source: &str, custom_path: &str) -> String {
    if source == "claude" && is_safe_request_path(custom_path) {
        custom_path.to_string()
    } else {
        format!("/hook/{source}")
    }
}

fn post(
    source: &str,
    port: &str,
    token: &str,
    form: &[(&str, String)],
    payload: &[u8],
    identity: Option<&str>,
    deadline: Instant,
) -> PostOutcome {
    let Some(port) = parse_endpoint(port, token) else {
        return PostOutcome::Failed;
    };
    let mut body = Vec::with_capacity(payload.len() * 3 / 2 + 512);
    for (name, value) in form {
        append_form_field(&mut body, name, value.as_bytes());
        body.push(b'&');
    }
    append_form_field(&mut body, "payload", payload);
    // Not `agentProcess`: an older Orca that can't check a Windows identity must not record one.
    // Optional, so an event near the size cap still reports without it.
    if let Some(identity) = identity {
        let mut field = Vec::with_capacity(160);
        field.push(b'&');
        append_form_field(&mut field, "windowsAgentProcess", identity.as_bytes());
        if body.len() + field.len() <= REQUEST_BYTE_LIMIT {
            body.extend_from_slice(&field);
        }
    }
    // The listener rejects a larger body, so skip the connection and the wait.
    if body.len() > REQUEST_BYTE_LIMIT {
        return PostOutcome::Failed;
    }
    let request = http_request(&hook_path(source, &var("ORCA_CUSTOM_HOOK_PATH")), port, token, &body);
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    // Do not start a new request once the run's limit has passed (e.g. during the late report).
    if Instant::now() >= deadline {
        return PostOutcome::TimedOut;
    }
    send_request(address, &request, CONNECT_TIMEOUT, TOTAL_TIMEOUT)
}

fn is_timeout(err: &io::Error) -> bool {
    matches!(err.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock)
}

/// Sends one HTTP request and drains its reply under a single wall-clock deadline.
fn send_request(
    address: SocketAddr,
    request: &[u8],
    connect_timeout: Duration,
    total_timeout: Duration,
) -> PostOutcome {
    let deadline = Instant::now() + total_timeout;
    let connect_budget = connect_timeout.min(deadline.saturating_duration_since(Instant::now()));
    if connect_budget.is_zero() {
        return PostOutcome::TimedOut;
    }
    let mut stream = match TcpStream::connect_timeout(&address, connect_budget) {
        Ok(stream) => stream,
        Err(err) if is_timeout(&err) => return PostOutcome::TimedOut,
        Err(_) => return PostOutcome::Failed,
    };
    // Why wait for the reply: the listener applies the event before answering, and an exit
    // before that would let the agent's next event overtake this one.
    match write_all_before(&mut stream, request, deadline) {
        PostOutcome::Done => drain_before(&mut stream, deadline),
        other => other,
    }
}

fn write_all_before(stream: &mut TcpStream, bytes: &[u8], deadline: Instant) -> PostOutcome {
    let mut written = 0;
    while written < bytes.len() {
        if !arm(stream, deadline) {
            return PostOutcome::TimedOut;
        }
        match stream.write(&bytes[written..]) {
            Ok(0) => return PostOutcome::Failed,
            Ok(count) => written += count,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) if is_timeout(&err) => return PostOutcome::TimedOut,
            Err(_) => return PostOutcome::Failed,
        }
    }
    PostOutcome::Done
}

fn drain_before(stream: &mut TcpStream, deadline: Instant) -> PostOutcome {
    let mut buffer = [0u8; 4096];
    loop {
        if !arm(stream, deadline) {
            return PostOutcome::TimedOut;
        }
        match stream.read(&mut buffer) {
            Ok(0) => return PostOutcome::Done,
            Ok(_) => {}
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) if is_timeout(&err) => return PostOutcome::TimedOut,
            Err(_) => return PostOutcome::Failed,
        }
    }
}

/// Bounds the next socket calls by what is left of the deadline; false once it has passed.
fn arm(stream: &TcpStream, deadline: Instant) -> bool {
    let remaining = deadline.saturating_duration_since(Instant::now());
    !remaining.is_zero()
        && stream.set_read_timeout(Some(remaining)).is_ok()
        && stream.set_write_timeout(Some(remaining)).is_ok()
}

/// Fire-and-forget late signal: sends only `agent` and `stage` without waiting for a reply,
/// with at most 0.2 s for connecting and writing together.
fn report_late(source: &str, port: &str, token: &str, stage: &str) {
    let Some(port) = parse_endpoint(port, token).filter(|_| !source.is_empty()) else {
        return;
    };
    let deadline = Instant::now() + LATE_REPORT_TIMEOUT;
    let mut body = Vec::with_capacity(64);
    append_form_field(&mut body, "agent", source.as_bytes());
    body.push(b'&');
    append_form_field(&mut body, "stage", stage.as_bytes());
    let request = http_request("/hook-late", port, token, &body);
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let connect_budget = deadline.saturating_duration_since(Instant::now());
    if connect_budget.is_zero() {
        return;
    }
    let Ok(mut stream) = TcpStream::connect_timeout(&address, connect_budget) else {
        return;
    };
    let _ = write_all_before(&mut stream, &request, deadline);
    let _ = stream.shutdown(Shutdown::Write);
}

/// `name=value` using `application/x-www-form-urlencoded` (`+` for space, matching `URLSearchParams`).
fn append_form_field(body: &mut Vec<u8>, name: &str, value: &[u8]) {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    body.extend_from_slice(name.as_bytes());
    body.push(b'=');
    for &byte in value {
        if byte == b' ' {
            body.push(b'+');
        } else if byte.is_ascii_alphanumeric() || matches!(byte, b'*' | b'-' | b'.' | b'_' | b'~') {
            body.push(byte);
        } else {
            body.extend_from_slice(&[
                b'%',
                HEX[usize::from(byte >> 4)],
                HEX[usize::from(byte & 15)],
            ]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        admit_and_load_coordinates, agent, append_form_field, hook_path, identity_value,
        send_request, vetoes_reporting, PostOutcome, CLAUDE_REPLY, HANDLED_EXIT_CODE, PANE_KEY,
        REQUEST_BYTE_LIMIT,
    };
    use std::cell::Cell;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;
    use std::time::{Duration, Instant};

    #[test]
    fn hook_path_uses_safe_custom_path_only_for_claude() {
        let custom = "/hook/custom/claude/work-claude";
        assert_eq!(hook_path("claude", custom), custom);
        assert_eq!(hook_path("claude", ""), "/hook/claude");
        for bad in [
            "hook/custom/claude/work",
            "//evil.test/hook",
            "/hook/custom/claude/a b",
            "/hook/custom/claude/a\r\nX-Injected: 1",
            "/hook/custom/claude/a\nb",
            "/hook/custom/claude/a\tb",
            "/hook/custom/claude/a\0b",
            "/hook/custom/claude/a\x7fb",
            "/hook/custom/claude/café",
            "/hook/custom/claude/a?x=1",
            "/hook/custom/claude/a#frag",
            "/hook/custom/claude/a\\b",
        ] {
            assert_eq!(hook_path("claude", bad), "/hook/claude", "bad={bad:?}");
        }
        assert_eq!(hook_path("antigravity", custom), "/hook/antigravity");
        assert_eq!(hook_path("codex", custom), "/hook/codex");
    }

    #[test]
    fn only_claude_restores_a_scrubbed_pane_key_from_its_alias() {
        let scrubbed = |name: &str| if name == "ORCA_AGENT_PANE" { "pane" } else { "" }.into();
        let resolve = |name| {
            identity_value(PANE_KEY, agent(name).unwrap().restores_scrubbed_identity, scrubbed)
        };
        assert_eq!(resolve("claude"), "pane");
        assert_eq!(resolve("antigravity"), "");
        let both = |name: &str| if name == "ORCA_PANE_KEY" { "live" } else { "alias" }.into();
        assert_eq!(identity_value(PANE_KEY, true, both), "live");
    }

    #[test]
    fn outside_orca_skips_endpoint_read_while_preserving_agent_replies_and_exit_codes() {
        let claude = agent("claude").unwrap();
        let agy = agent("antigravity").unwrap();
        assert_eq!(claude.reply, CLAUDE_REPLY);
        assert_eq!(claude.exit_code, 0);
        assert_eq!(agy.reply, b"");
        assert_eq!(agy.exit_code, HANDLED_EXIT_CODE);

        // Endpoint-only env (no pane key) must never open the endpoint file for either agent.
        let endpoint_only = |name: &str| match name {
            "ORCA_AGENT_HOOK_PORT" => "4321".into(),
            "ORCA_AGENT_HOOK_TOKEN" => "tok".into(),
            "ORCA_AGENT_HOOK_ENDPOINT" => "/tmp/should-not-open".into(),
            _ => String::new(),
        };
        for current in [&claude, &agy] {
            let opened = Cell::new(false);
            let result = admit_and_load_coordinates(current, endpoint_only, || {
                opened.set(true);
                "set ORCA_AGENT_HOOK_PORT=9999\r\nset ORCA_AGENT_HOOK_TOKEN=fresh\r\n".into()
            });
            assert!(result.is_none());
            assert!(!opened.get(), "endpoint file opened outside Orca for {}", current.source);
        }

        // Scrub-safe alias alone must be rejected without opening endpoint for antigravity,
        // and admitted with rotated endpoint refresh for claude.
        let alias_only = |name: &str| match name {
            "ORCA_AGENT_PANE" => "pane-alias".into(),
            "ORCA_AGENT_HOOK_PORT" => "1111".into(),
            "ORCA_AGENT_HOOK_TOKEN" => "stale".into(),
            _ => String::new(),
        };
        let agy_opened = Cell::new(false);
        assert!(admit_and_load_coordinates(&agy, alias_only, || {
            agy_opened.set(true);
            String::new()
        })
        .is_none());
        assert!(!agy_opened.get());

        let claude_opened = Cell::new(false);
        let admitted = admit_and_load_coordinates(&claude, alias_only, || {
            claude_opened.set(true);
            "set ORCA_AGENT_HOOK_PORT=2222\r\nset ORCA_AGENT_HOOK_TOKEN=rotated\r\n".into()
        });
        assert!(claude_opened.get());
        let (pane_key, _, port, token) = admitted.expect("claude alias should admit");
        assert_eq!((pane_key.as_str(), port.as_str(), token.as_str()), ("pane-alias", "2222", "rotated"));

        // Env-vetoed Claude (background session) must never open the endpoint file.
        let vetoed = |name: &str| match name {
            "ORCA_PANE_KEY" => "pane-1".into(),
            "CLAUDE_JOB_DIR" => "job".into(),
            _ => String::new(),
        };
        let vetoed_opened = Cell::new(false);
        assert!(admit_and_load_coordinates(&claude, vetoed, || {
            vetoed_opened.set(true);
            String::new()
        })
        .is_none());
        assert!(!vetoed_opened.get());
    }

    #[test]
    fn claude_vscode_entrypoint_vetoes_only_claude_reporting() {
        let entrypoint = |value: &'static str| {
            move |name: &str| -> String {
                if name == "CLAUDE_CODE_ENTRYPOINT" { value } else { "" }.into()
            }
        };
        let claude = agent("claude").unwrap();
        assert!(vetoes_reporting(&claude, entrypoint("claude-vscode")));
        assert!(!vetoes_reporting(&claude, entrypoint("cli")));
        assert!(!vetoes_reporting(&agent("antigravity").unwrap(), entrypoint("claude-vscode")));
        let job = |name: &str| if name == "CLAUDE_JOB_DIR" { "job" } else { "" }.into();
        assert!(vetoes_reporting(&claude, job));
    }

    #[test]
    fn encodes_spaces_as_plus_and_percent_encodes_plus() {
        let mut body = Vec::new();
        append_form_field(&mut body, "payload", b"{\"a\": \"hello world + *\"}");
        assert_eq!(
            String::from_utf8(body).unwrap(),
            "payload=%7B%22a%22%3A+%22hello+world+%2B+*%22%7D"
        );
    }

    #[test]
    fn spaced_large_payload_stays_within_request_limit() {
        let payload = "a ".repeat(400_000);
        let mut body = Vec::new();
        append_form_field(&mut body, "payload", payload.as_bytes());
        assert!(body.len() <= REQUEST_BYTE_LIMIT);
    }

    #[test]
    fn a_listener_that_trickles_bytes_ends_at_the_deadline() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut req = [0u8; 256];
            let _ = stream.read(&mut req);
            let _ = stream.write_all(b"HTTP/1.1 204 No Content\r\n\r\n");
            for _ in 0..80 {
                thread::sleep(Duration::from_millis(25));
                if stream.write_all(b"x").is_err() {
                    break;
                }
            }
        });

        let request = b"POST /hook/claude HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let start = Instant::now();
        let outcome = send_request(
            address,
            request,
            Duration::from_millis(200),
            Duration::from_millis(150),
        );
        let elapsed = start.elapsed();
        assert_eq!(outcome, PostOutcome::TimedOut);
        assert!(
            elapsed < Duration::from_millis(800),
            "trickling listener held send_request for {elapsed:?}"
        );
        let _ = server.join();
    }
}
