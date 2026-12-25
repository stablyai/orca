//! Orca's native Windows agent hook, registered as `orca-agent-hook.exe <agent>`: answers
//! the agent's reply, then posts the hook payload to Orca's loopback listener and waits for
//! the reply, so status events arrive in the order the agent emitted them. A `claude` entry
//! with `permission-request` waits for Orca's decision instead, and prints that or `{}`.
//!
//! Why native: the `.cmd` form costs a cmd.exe start (plus the user's AutoRun) and
//! a curl.exe start on every event, and only an executable runs the same way under
//! Git Bash, PowerShell, and a direct CreateProcess (#20913). The `claude` contract
//! mirrors the managed Windows script in src/main/claude/hooks/hook-script.ts. The `antigravity`
//! contract replaces the Electron-as-Node reader that src/main/antigravity/hook-script.ts
//! falls back to; that script prints agy's reply and discards this program's stdout.

mod agent_process;
mod bounded_stdin;

use agent_process::AgentImages;
use bounded_stdin::{read_json_payload, Limits};
use std::env;
use std::fs::File;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

// Same caps as the curl form's `--connect-timeout 0.5 --max-time 1.5`.
const CONNECT_TIMEOUT: Duration = Duration::from_millis(500);
const TOTAL_TIMEOUT: Duration = Duration::from_millis(1500);
// Orca answers within its 122 s hold; the managed entry's 130 s timeout outlasts both.
const PERMISSION_ANSWER_TIMEOUT: Duration = Duration::from_secs(126);
// Matches WINDOWS_HOOK_PERMISSION_ANSWER_ARGUMENT in windows-native-hook-executable.ts.
const PERMISSION_ANSWER_ARGUMENT: &str = "permission-request";
const PERMISSION_DECISION_START: &[u8] =
    br#"{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":""#;
const ENDPOINT_FILE_BYTE_LIMIT: u64 = 64 * 1024;
// Same cap as src/shared/agent-hook-listener/request-body.ts HOOK_REQUEST_MAX_BYTES.
const REQUEST_BYTE_LIMIT: usize = 1280 * 1024;
// agy writes its payload at spawn and kills the hook at 10 s, so stdin plus the post must
// stay far below that even when a loaded host delays this process (#41298).
const ANTIGRAVITY_STDIN_LIMITS: Limits = Limits {
    first_byte: Duration::from_millis(2000),
    idle: Duration::from_millis(1000),
    total: Duration::from_millis(3000),
    max_bytes: REQUEST_BYTE_LIMIT,
};
// Nothing is printed until Orca answers, so an abandoned stdin must not hold the reply back.
const PERMISSION_STDIN_LIMITS: Limits = Limits {
    first_byte: Duration::from_secs(10),
    idle: Duration::from_secs(10),
    total: Duration::from_secs(10),
    max_bytes: REQUEST_BYTE_LIMIT,
};

// Tells the antigravity core script this build owned stdin; older builds exit 0 for any agent,
// so the script falls back to its Node reader. Matches src/main/antigravity/hook-script.ts.
const ANTIGRAVITY_HANDLED_EXIT_CODE: i32 = 17;

/// What one agent's hooks report under, and which of its env vars veto reporting.
struct Agent {
    source: &'static str,
    /// Printed before any other work; empty when the calling script answers the agent.
    reply: &'static [u8],
    /// Set means the event is not this pane's to report: exit without owning stdin.
    exit_vars: &'static [&'static str],
    /// Same veto when the env var holds exactly this value.
    exit_values: &'static [(&'static str, &'static str)],
    /// Some when the caller may hold stdin open after writing one JSON value.
    stdin_limits: Option<&'static Limits>,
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
            // Background sessions inherit pane env (#9236); Grok/Devin replay Claude hooks.
            // Exit before draining: callers may hold stdin open indefinitely (#24907).
            exit_vars: &["CLAUDE_JOB_DIR", "GROK_HOOK_EVENT", "DEVIN_PROJECT_DIR"],
            // A VS Code extension session can inherit the launching Orca pane's hook credentials.
            exit_values: &[("CLAUDE_CODE_ENTRYPOINT", "claude-vscode")],
            reply: CLAUDE_REPLY,
            stdin_limits: None,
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
            stdin_limits: Some(&ANTIGRAVITY_STDIN_LIMITS),
            event_var: Some("ORCA_ANTIGRAVITY_EVENT"),
            exit_code: ANTIGRAVITY_HANDLED_EXIT_CODE,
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

fn main() {
    let agent = env::args_os().nth(1).and_then(|arg| agent(arg.to_str()?));
    // Last, after the script path an exec-form entry also passes.
    let answers = env::args_os().skip(2).last().is_some_and(|arg| arg == PERMISSION_ANSWER_ARGUMENT);
    if let Some(agent) = agent.as_ref().filter(|agent| answers && agent.source == "claude") {
        let decision = run(agent, Some(Instant::now() + PERMISSION_ANSWER_TIMEOUT));
        print(decision.as_deref().unwrap_or(CLAUDE_REPLY));
        std::process::exit(0);
    }
    let reply = agent.as_ref().map_or(CLAUDE_REPLY, |agent| agent.reply);
    if !reply.is_empty() {
        print(reply);
    }
    // Why no stdin for an unknown agent: a newer Orca may register one this copy predates.
    let exit_code = agent.as_ref().map_or(0, |agent| agent.exit_code);
    if let Some(agent) = agent {
        run(&agent, None);
    }
    // Why never a failure code: a hook failure must never block or fail the agent's tool call.
    std::process::exit(exit_code);
}

fn print(reply: &[u8]) {
    let mut stdout = io::stdout();
    let _ = stdout.write_all(reply);
    let _ = stdout.flush();
}

/// Posts the event. With `answer_by`, waits until then for Orca's permission decision and returns it.
fn run(agent: &Agent, answer_by: Option<Instant>) -> Option<Vec<u8>> {
    let (pane_key, endpoint, port, token) =
        admit_and_load_coordinates(agent, var, read_endpoint_file)?;
    let coordinate = |key: &str| endpoint_value(&endpoint, key).unwrap_or_else(|| var(key));
    let identity_var = |names| identity_value(names, agent.restores_scrubbed_identity, var);
    if vetoes_reporting(agent, var) {
        return None;
    }
    let payload = match answer_by.map(|_| &PERMISSION_STDIN_LIMITS).or(agent.stdin_limits) {
        Some(limits) => match read_json_payload(limits) {
            // Events without stdin still report their status.
            Some(payload) if payload.iter().all(u8::is_ascii_whitespace) => b"{}".to_vec(),
            Some(payload) => payload,
            None => return None,
        },
        None => {
            let mut payload = Vec::new();
            let _ = io::stdin().lock().read_to_end(&mut payload);
            payload
        }
    };
    let mut form = vec![
        ("paneKey", pane_key),
        ("tabId", var("ORCA_TAB_ID")),
        ("launchToken", identity_var(LAUNCH_TOKEN)),
        ("worktreeId", var("ORCA_WORKTREE_ID")),
        ("env", coordinate("ORCA_AGENT_HOOK_ENV")),
        ("version", coordinate("ORCA_AGENT_HOOK_VERSION")),
    ];
    if let Some(event_var) = agent.event_var {
        form.push(("hook_event_name", var(event_var)));
    }
    // Lets the host tell this agent's exit, or a process that reused its PID, from a live owner.
    let identity = agent_process::capture(&agent.images);
    post(agent.source, &port, &token, &form, &payload, identity.as_deref(), answer_by)
}

/// Admits only events with pane identity before opening any endpoint file or reading stdin.
fn admit_and_load_coordinates(
    agent: &Agent,
    lookup: impl Fn(&str) -> String,
    read_endpoint: impl FnOnce() -> String,
) -> Option<(String, String, String, String)> {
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

fn post(
    source: &str,
    port: &str,
    token: &str,
    form: &[(&str, String)],
    payload: &[u8],
    identity: Option<&str>,
    answer_by: Option<Instant>,
) -> Option<Vec<u8>> {
    let port = port.parse::<u16>().ok()?;
    // A header value cannot carry control characters; such a token never authenticates anyway.
    if port == 0 || token.bytes().any(|byte| byte < 0x20 || byte == 0x7f) {
        return None;
    }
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
        return None;
    }
    let decision_header = match answer_by {
        Some(_) => "X-Orca-Hook-Decision: claude-permission-request-v1\r\n",
        None => "",
    };
    let mut request = format!(
        "POST /hook/{source} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\
         Content-Type: application/x-www-form-urlencoded\r\n\
         X-Orca-Agent-Hook-Token: {token}\r\n{decision_header}Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    request.extend_from_slice(&body);

    let deadline = answer_by.unwrap_or_else(|| Instant::now() + TOTAL_TIMEOUT);
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&address, CONNECT_TIMEOUT).ok()?;
    // Why wait for the reply: the listener applies the event before answering, and an exit
    // before that would let the agent's next event overtake this one.
    if arm(&stream, deadline) && stream.write_all(&request).is_ok() && arm(&stream, deadline) {
        if answer_by.is_some() {
            return read_permission_decision(&mut stream, deadline);
        }
        let _ = io::copy(&mut stream, &mut io::sink());
    }
    None
}

fn read_permission_decision(stream: &mut TcpStream, deadline: Instant) -> Option<Vec<u8>> {
    let mut response = Vec::new();
    let mut chunk = [0u8; 4096];
    while response.len() <= REQUEST_BYTE_LIMIT && arm(stream, deadline) {
        let count = stream.read(&mut chunk).ok().filter(|count| *count > 0)?;
        response.extend_from_slice(&chunk[..count]);
        if let Some(decision) = permission_decision(&response) {
            return Some([decision, b"\r\n"].concat());
        }
    }
    None
}

/// The body of a complete 200 response, only when it is a PermissionRequest decision.
fn permission_decision(response: &[u8]) -> Option<&[u8]> {
    let head_end = response.windows(4).position(|window| window == b"\r\n\r\n")?;
    let mut head = std::str::from_utf8(&response[..head_end]).ok()?.lines();
    if head.next()?.split(' ').nth(1) != Some("200") {
        return None;
    }
    let length = head.find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("content-length").then(|| value.trim().parse::<usize>().ok())?
    })?;
    let body = &response[head_end + 4..];
    let is_decision = body.starts_with(PERMISSION_DECISION_START) && body.ends_with(b"}}}");
    (body.len() == length && is_decision).then_some(body)
}

/// Bounds the next socket calls by what is left of the deadline; false once it has passed.
fn arm(stream: &TcpStream, deadline: Instant) -> bool {
    let remaining = deadline.saturating_duration_since(Instant::now());
    !remaining.is_zero()
        && stream.set_read_timeout(Some(remaining)).is_ok()
        && stream.set_write_timeout(Some(remaining)).is_ok()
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
        admit_and_load_coordinates, agent, append_form_field, identity_value, permission_decision,
        vetoes_reporting, ANTIGRAVITY_HANDLED_EXIT_CODE, CLAUDE_REPLY, PANE_KEY, REQUEST_BYTE_LIMIT,
    };
    use std::cell::Cell;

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
        assert_eq!(agy.exit_code, ANTIGRAVITY_HANDLED_EXIT_CODE);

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
    fn only_a_complete_permission_decision_is_printed() {
        let allow = r#"{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}"#;
        let response = |status: &str, length: usize, body: &str| {
            format!("HTTP/1.1 {status}\r\nContent-Length: {length}\r\n\r\n{body}").into_bytes()
        };
        let complete = response("200 OK", allow.len(), allow);
        assert_eq!(permission_decision(&complete), Some(allow.as_bytes()));
        for end in 0..complete.len() {
            assert_eq!(permission_decision(&complete[..end]), None);
        }
        assert_eq!(permission_decision(&response("403 Forbidden", allow.len(), allow)), None);
        assert_eq!(permission_decision(&response("200 OK", 2, "{}")), None);
        let other = allow.replace("PermissionRequest", "PreToolUse");
        assert_eq!(permission_decision(&response("200 OK", other.len(), &other)), None);
        assert_eq!(permission_decision(b"HTTP/1.1 204 No Content\r\n\r\n"), None);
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
}
