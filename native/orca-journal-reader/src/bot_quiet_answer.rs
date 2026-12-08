//! Mirrors `shared/bot-quiet-result.ts` and `turn-reply-task-teardown.ts`.

use serde_json::Value;
use std::collections::HashSet;

pub fn is_quiet_bot_result(msg: &str) -> bool {
    let bare = msg.trim().trim_start_matches(['`', '*', '_']);
    let Some(tail) = bare.strip_prefix("NO_REPLY") else {
        return false;
    };
    let mut chars = tail.chars();
    tail.chars().all(|c| "`*_.!".contains(c))
        || (chars.next().is_some_and(|c| !c.is_whitespace() && c != '_')
            && tail.chars().count() <= 16
            && chars.all(|c| !c.is_whitespace()))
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
