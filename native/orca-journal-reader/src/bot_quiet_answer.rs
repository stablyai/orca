//! Mirrors `shared/bot-quiet-result.ts` and `turn-reply-task-teardown.ts`.

use serde_json::Value;
use std::collections::HashSet;

const MARKER: &str = "NO_REPLY";

pub fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// `MARKER_TAIL`: dressing, or one glued token of at most 16 characters.
fn tail_fits(tail: &str) -> bool {
    tail.chars().all(|c| "`*_.!".contains(c))
        || (tail
            .chars()
            .next()
            .is_some_and(|c| c != '_' && !is_js_space(c))
            && tail.chars().count() <= 16
            && !tail.chars().any(is_js_space))
}

/// The non-space run at the start of `s`.
fn glued_run(s: &str) -> &str {
    s.split(is_js_space).next().unwrap_or("")
}

pub fn is_quiet_bot_result(msg: &str) -> bool {
    let bare = js_trim(msg).trim_start_matches(['`', '*', '_']);
    bare.strip_prefix(MARKER).is_some_and(tail_fits)
}

/// Skips `[ \t]*\r?\n` at `from`; returns the index after the newline.
fn line_end(s: &str, from: usize) -> Option<usize> {
    let rest = s[from..].trim_start_matches([' ', '\t']);
    let rest = rest.strip_prefix('\r').unwrap_or(rest);
    let after_newline = rest.strip_prefix('\n')?;
    Some(s.len() - after_newline.len())
}

/// One `[ \t]*[`*_]*NO_REPLY TAIL[ \t]*\r?\n` at `from`.
fn marker_line(s: &str, from: usize) -> Option<usize> {
    let rest = s[from..]
        .trim_start_matches([' ', '\t'])
        .trim_start_matches(['`', '*', '_']);
    let after_marker = rest.strip_prefix(MARKER)?;
    let tail = glued_run(after_marker);
    if !tail_fits(tail) {
        return None;
    }
    line_end(s, s.len() - after_marker.len() + tail.len())
}

fn leading_marker_lines(s: &str) -> Option<usize> {
    let mut end = None;
    let mut from = 0;
    while let Some(next) = marker_line(s, from) {
        from = next;
        end = Some(next);
        while let Some(blank) = line_end(s, from) {
            from = blank;
            end = Some(blank);
        }
    }
    end
}

/// `^NO_REPLY TAIL[ \t]+`
fn inline_marker_start(s: &str) -> Option<usize> {
    let after = s.strip_prefix(MARKER)?;
    let tail = glued_run(after);
    if !tail_fits(tail) {
        return None;
    }
    let gap = &after[tail.len()..];
    let spaces = gap.len() - gap.trim_start_matches([' ', '\t']).len();
    (spaces > 0).then_some(MARKER.len() + tail.len() + spaces)
}

fn without_leading_marker(message: &str) -> &str {
    let start = message.trim_start_matches(is_js_space);
    match leading_marker_lines(start).or_else(|| inline_marker_start(start)) {
        Some(len) => &start[len..],
        None => message,
    }
}

/// `[.!?][ \t]+([`*_]*N\S*)$` on a line; returns the punctuation index and the marker token.
fn inline_marker_end(line: &str) -> Option<(usize, &str)> {
    let token_start = line.rfind([' ', '\t'])? + 1;
    let token = &line[token_start..];
    let body = token.trim_start_matches(['`', '*', '_']);
    if !body.starts_with('N') || token.chars().any(is_js_space) {
        return None;
    }
    let head = line[..token_start].trim_end_matches([' ', '\t']);
    head.ends_with(['.', '!', '?'])
        .then(|| (head.len() - 1, token))
}

fn without_trailing_marker(message: &str, matches: fn(&str) -> bool) -> &str {
    let mut end = js_trim(message).len();
    let last_line_matches: fn(&str) -> bool = if message[end..].contains('\n') {
        is_quiet_bot_result
    } else {
        matches
    };
    let mut skipped = false;
    while end > 0 {
        let start = message[..end].rfind('\n').map_or(0, |i| i + 1);
        let line = message[start..end].trim_end_matches(is_js_space);
        let words = line.trim_start_matches(is_js_space);
        let matches_marker: fn(&str) -> bool = if skipped {
            is_quiet_bot_result
        } else {
            last_line_matches
        };
        if matches_marker(words) || (skipped && words.is_empty()) {
            skipped = true;
            end = start.saturating_sub(1);
            continue;
        }
        if let Some((at, token)) = inline_marker_end(line) {
            if matches_marker(token) {
                return &message[..start + at + 1];
            }
        }
        return if skipped {
            &message[..start + line.len()]
        } else {
            message
        };
    }
    if skipped {
        ""
    } else {
        message
    }
}

pub fn strip_quiet_bot_marker(message: &str) -> String {
    if !message.contains(MARKER) {
        return message.to_owned();
    }
    let cleaned = without_trailing_marker(without_leading_marker(message), is_quiet_bot_result);
    if !js_trim(cleaned).is_empty() && !is_quiet_bot_result(cleaned) {
        cleaned.to_owned()
    } else {
        message.to_owned()
    }
}

#[derive(Default)]
pub struct TaskTeardown {
    task_killed: HashSet<String>,
    task_awaiting_kill: HashSet<String>,
    task_lookup: bool,
    subagent_kill: bool,
    subagent_lookup: bool,
    stop_kill: bool,
}

enum Step {
    Task { kill: bool, id: Option<String> },
    Subagent { kill: bool },
    Stop { kill: bool },
}

fn is_stop(name: &str) -> bool {
    matches!(name, "taskstop" | "task_stop" | "killshell" | "kill_shell")
}

/// `exact`, optionally followed by `[: ].+`.
fn titled(name: &str, exact: &str) -> bool {
    name.strip_prefix(exact).is_some_and(|rest| {
        rest.is_empty()
            || (rest.len() > 1
                && rest.starts_with([':', ' '])
                && !rest[1..].contains(['\n', '\r', '\u{2028}', '\u{2029}']))
    })
}

fn is_manage(name: &str, noun: &str) -> bool {
    name.strip_prefix("manage")
        .is_some_and(|rest| rest.strip_prefix([' ', '_', '-']).unwrap_or(rest) == noun)
}

fn step(body: &Value) -> Option<Step> {
    let lowered = body["name"].as_str()?.trim().to_lowercase();
    let name = lowered.strip_prefix("default_api:").unwrap_or(&lowered);
    if is_stop(name) {
        return Some(Step::Stop { kill: true });
    }
    let input = &body["input"];
    if !input.is_object() && !input.is_array() {
        return None;
    }
    if matches!(name, "toolsearch" | "tool_search") {
        let query = input["query"].as_str()?.to_lowercase();
        return is_stop(query.strip_prefix("select:")?.trim())
            .then_some(Step::Stop { kill: false });
    }
    let verb = input
        .get("Action")
        .or_else(|| input.get("action"))
        .and_then(Value::as_str)
        .map(|v| v.trim().to_lowercase());
    let verb = verb.as_deref();
    if is_manage(name, "task")
        || name == "list tasks"
        || titled(name, "task status")
        || titled(name, "kill task")
    {
        return match verb {
            Some("list") => Some(Step::Task {
                kill: false,
                id: None,
            }),
            Some("kill" | "status") => {
                let raw = ["TaskId", "taskId", "task_id"]
                    .iter()
                    .find_map(|key| input.get(key))?;
                let id = raw.as_str().map(str::trim).filter(|id| !id.is_empty())?;
                Some(Step::Task {
                    kill: verb == Some("kill"),
                    id: Some(id.to_owned()),
                })
            }
            _ => None,
        };
    }
    if is_manage(name, "subagent")
        || is_manage(name, "subagents")
        || name == "list subagents"
        || [
            "kill subagent",
            "kill subagents",
            "kill all subagent",
            "kill all subagents",
        ]
        .iter()
        .any(|exact| titled(name, exact))
    {
        return match verb {
            Some("kill" | "kill_all") => Some(Step::Subagent { kill: true }),
            Some("list") => Some(Step::Subagent { kill: false }),
            _ => None,
        };
    }
    None
}

impl TaskTeardown {
    /// Takes the next older call; false once it is not part of a trailing teardown.
    pub fn extend(&mut self, body: &Value) -> bool {
        if body["kind"].as_str() != Some("tool-call")
            || body["state"].as_str() != Some("completed")
            || body
                .get("exitCode")
                .is_some_and(|c| c.as_f64() != Some(0.0))
            || body.get("mcpIdentity").is_some()
        {
            return false;
        }
        match step(body) {
            None => return false,
            Some(Step::Task {
                kill: true,
                id: Some(id),
            }) => {
                self.task_awaiting_kill.remove(&id);
                self.task_killed.insert(id);
            }
            Some(Step::Task { id: Some(id), .. }) => {
                if !self.task_killed.contains(&id) {
                    self.task_awaiting_kill.insert(id);
                }
            }
            Some(Step::Task { .. }) => self.task_lookup = true,
            Some(Step::Subagent { kill: true }) => self.subagent_kill = true,
            Some(Step::Subagent { .. }) => self.subagent_lookup = true,
            Some(Step::Stop { kill: true }) => self.stop_kill = true,
            // ToolSearch only prepares a later TaskStop/KillShell, never trails one.
            Some(Step::Stop { .. }) => return self.stop_kill,
        }
        true
    }

    /// Whether the calls taken so far still count as work after an answer.
    pub fn is_lookup_only(&self) -> bool {
        let has_kill = !self.task_killed.is_empty() || self.subagent_kill || self.stop_kill;
        let paired = self.task_awaiting_kill.is_empty()
            && (!self.task_lookup || !self.task_killed.is_empty())
            && (!self.subagent_lookup || self.subagent_kill);
        !(has_kill && paired)
    }
}
