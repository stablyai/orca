use crate::claude_text::{field, first_prompt, normalized, parts, status_prompt, title_part, trim};
use crate::claude_transcript::{
    date, quote, records, MessageSink, Session, Transcript, RECORD_LIMIT,
};
use regex::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::Path;
use std::sync::LazyLock;

pub const FILE_PROVIDERS: [(&str, &str, &str); 6] = [
    (
        "antigravity",
        "antigravityBrainDir",
        ".gemini/antigravity-cli/brain",
    ),
    ("codex", "codexSessionsDir", ".codex/sessions"),
    ("gemini", "geminiSessionsDir", ".gemini/tmp"),
    ("pi", "piSessionsDir", ".pi/agent/sessions"),
    ("omp", "ompSessionsDir", ".omp/agent/sessions"),
    (
        "opencode",
        "opencodeStorageDir",
        ".local/share/opencode/storage",
    ),
];

pub fn extensions(agent: &str, path: &Path) -> bool {
    if agent == "antigravity" {
        return antigravity_layout(path).is_some();
    }
    if agent == "opencode" {
        return path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"));
    }
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            ext.eq_ignore_ascii_case("jsonl")
                || agent == "codex"
                    && path
                        .file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| {
                            name.starts_with("rollout-") && name.ends_with(".jsonl.zst")
                        })
                || agent == "gemini" && ext.eq_ignore_ascii_case("json")
        })
}

pub fn label(agent: &str) -> &'static str {
    match agent {
        "antigravity" => "Antigravity",
        "codex" => "Codex",
        "gemini" => "Gemini",
        "pi" => "Pi",
        "omp" => "OMP",
        "opencode" => "OpenCode",
        _ => "Claude",
    }
}

pub fn antigravity_layout(path: &Path) -> Option<(&Path, bool)> {
    let name = path.file_name()?.to_str()?;
    let parent = path.parent()?;
    let chunked = parent.parent()?.ends_with("chunks")
        && (parent.ends_with("transcript") || parent.ends_with("transcript_full"))
        && name.to_ascii_lowercase().ends_with(".jsonl");
    let logs = if chunked {
        parent.parent()?.parent()?
    } else {
        parent
    };
    if !logs.ends_with("logs")
        || !logs.parent()?.ends_with(".system_generated")
        || !chunked && !matches!(name, "transcript.jsonl" | "transcript_full.jsonl")
    {
        return None;
    }
    Some((logs.parent()?.parent()?, chunked))
}

pub fn chunk_sort_key(path: &Path) -> (String, Option<u64>, std::path::PathBuf) {
    let stem = path
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    let prefix = stem.trim_end_matches(|c: char| c.is_ascii_digit());
    (
        prefix.to_ascii_lowercase(),
        stem[prefix.len()..].parse().ok(),
        path.to_owned(),
    )
}

fn antigravity<'a>(
    file: &Transcript,
    host: &str,
    full: bool,
    sink: Option<&'a mut MessageSink<'a>>,
) -> io::Result<(Value, usize, bool)> {
    let Some((conversation, chunked)) = antigravity_layout(&file.path) else {
        return Ok((Value::Null, 0, false));
    };
    let mut session = Session::new(file);
    session.sink = sink;
    session.id = conversation
        .file_name()
        .and_then(|id| id.to_str())
        .unwrap_or_default()
        .to_owned();
    let mut opening = None;
    let mut first = true;
    let root = conversation.parent().and_then(Path::parent);
    let mut paths = vec![file.path.clone()];
    if chunked {
        let series = file.path.parent().expect("chunk directory");
        paths = fs::read_dir(series)?
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
            .map(|entry| entry.path())
            .filter(|path| {
                path.extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl"))
            })
            .collect();
        paths.sort_by_cached_key(|path| chunk_sort_key(path));
    }
    let mut bytes = 0;
    let mut skipped = false;
    for path in paths {
        let (count, omitted) = records(&path, RECORD_LIMIT, |line| {
            let Ok(record) = serde_json::from_str::<Value>(line) else {
                return true;
            };
            let at = date(&record["created_at"]);
            session.timeline(at);
            let (Some(source), Some(kind), Some(mut text)) = (
                field(&record["source"]),
                field(&record["type"]),
                field(&record["content"]),
            ) else {
                return true;
            };
            if matches!(source, "USER_EXPLICIT" | "USER")
                && matches!(kind, "USER_INPUT" | "REQUEST")
            {
                if let Some((_, body)) = text.split_once("<USER_REQUEST>") {
                    text = trim(
                        body.split_once("</USER_REQUEST>")
                            .map_or(body, |(before, _)| before),
                    );
                }
                if text.is_empty() {
                    return true;
                }
                session.count += 1;
                let title = normalized([text], 96);
                if first {
                    first = false;
                    if let Some(title) = title.as_ref().filter(|title| {
                        !title.ends_with("...") && text.encode_utf16().count() <= 4096
                    }) {
                        let hash: String = Sha256::digest(title)
                            .iter()
                            .map(|byte| format!("{byte:02x}"))
                            .collect();
                        opening = Some(
                            json!({"hash":hash,"timestamp":at.map(crate::claude_transcript::iso)}),
                        );
                    }
                }
                if session.title.is_none() {
                    session.title = title;
                }
                if full && session.first.is_none() {
                    session.first = first_prompt(&json!(text));
                }
                session.preview("user", &json!(text), at);
            } else if source == "MODEL" && kind == "PLANNER_RESPONSE" {
                session.count += 1;
                session.preview("assistant", &json!(text), at);
            }
            true
        })?;
        bytes += count;
        skipped |= omitted;
    }
    let invocation = format!("agy --conversation {}", quote(&session.id));
    let mut row = session.finish_provider(
        file,
        host,
        "antigravity",
        label("antigravity"),
        invocation,
        Some("fallback"),
    );
    row["cwd"] = json!(root.and_then(|root| crate::antigravity_workspace::resolve(
        root,
        row["sessionId"].as_str().unwrap_or_default(),
        opening.as_ref()
    )));
    if let Some(opening) = opening {
        row["antigravityOpeningPrompt"] = opening;
    }
    Ok((row, bytes, skipped))
}

fn text_title(content: &Value) -> Option<String> {
    normalized(parts(content).filter_map(title_part), 96)
}

pub fn tokens(value: &Value) -> f64 {
    for key in ["total", "totalTokens", "total_tokens"] {
        if let Some(total) = value[key].as_f64().filter(|number| *number > 0.0) {
            return total;
        }
    }
    [
        "input",
        "inputTokens",
        "input_tokens",
        "output",
        "outputTokens",
        "output_tokens",
        "cacheRead",
        "cacheReadTokens",
        "cache_read_input_tokens",
        "cacheWrite",
        "cacheWriteTokens",
        "cache_creation_input_tokens",
        "cached",
        "cachedInputTokens",
        "cached_input_tokens",
        "reasoning",
        "reasoningOutputTokens",
        "reasoning_output_tokens",
    ]
    .iter()
    .filter_map(|key| value[key].as_f64())
    .sum()
}

fn assign(target: &mut Option<String>, value: &Value) {
    if let Some(text) = field(value) {
        *target = Some(text.to_owned());
    }
}

fn codex_home(file: &Transcript) -> Option<&Path> {
    file.root.as_deref().and_then(Path::parent).or_else(|| {
        file.path
            .ancestors()
            .find(|path| path.ends_with("sessions"))
            .and_then(Path::parent)
    })
}

fn codex_usage(usage: &Value) -> Option<f64> {
    usage.is_object().then(|| {
        usage["total_tokens"]
            .as_f64()
            .filter(|total| *total > 0.0)
            .unwrap_or_else(|| {
                usage["input_tokens"].as_f64().unwrap_or(0.0)
                    + usage["output_tokens"].as_f64().unwrap_or(0.0)
            })
    })
}

fn codex_tool(
    session: &mut Session<'_>,
    kind: Option<&str>,
    payload: &Value,
    stamp: Option<chrono::DateTime<chrono::Utc>>,
) {
    if session.sink.is_none() {
        return;
    }
    if kind == Some("response_item") {
        match payload["type"].as_str() {
            Some("function_call_output" | "custom_tool_call_output") => {
                let output = &payload["output"];
                let content = output
                    .get("content")
                    .or_else(|| output.get("output"))
                    .unwrap_or(output);
                session.capture_content(
                    "tool",
                    &json!([{"type":"tool_result","content":content}]),
                    stamp,
                );
            }
            Some("function_call" | "local_shell_call" | "custom_tool_call") => {
                let mut input = ["arguments", "input", "action"]
                    .iter()
                    .find_map(|key| payload.get(key).filter(|v| !v.is_null()))
                    .cloned()
                    .unwrap_or_default();
                if let Some(argv) = input["command"].as_array() {
                    input["command"] = json!(argv
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(" "));
                }
                session.capture_content("tool", &json!([{"type":"tool_use","name":payload["name"].as_str().unwrap_or("tool"),"input":input}]), stamp);
            }
            _ => {}
        }
    } else if kind == Some("event_msg") && payload["type"] == "item_completed" {
        let item = &payload["item"];
        match item["type"].as_str() {
            Some("CommandExecution" | "command_execution" | "commandExecution") => {
                let command = item["command"]
                    .as_array()
                    .map(|argv| {
                        crate::codex_command::presentation(argv.iter().filter_map(Value::as_str))
                    })
                    .map(Value::String)
                    .unwrap_or_else(|| item["command"].clone());
                session.capture_content("tool", &json!([
                    {"type":"tool_use","name":"shell","input":command},
                    {"type":"tool_result","content":item.get("aggregated_output").or_else(|| item.get("aggregatedOutput"))}
                ]), stamp);
            }
            Some("FileChange" | "file_change" | "fileChange") => {
                if let Some(changes) = item["changes"].as_array() {
                    for change in changes {
                        session.capture_content("tool", &json!([
                            {"type":"tool_use","name":"apply_patch","input":{"path":change["path"]}},
                            {"type":"tool_result","content":change["diff"]}
                        ]), stamp);
                    }
                } else if let Some(changes) = item["changes"].as_object() {
                    for (path, change) in changes {
                        let diff = change
                            .get("unified_diff")
                            .or_else(|| change.get("content"))
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        let diff = change["move_path"]
                            .as_str()
                            .filter(|path| !path.is_empty())
                            .map_or_else(
                                || diff.to_owned(),
                                |dest| format!("{diff}\n\nMoved to: {dest}"),
                            );
                        session.capture_content(
                            "tool",
                            &json!([
                                {"type":"tool_use","name":"apply_patch","input":{"path":path}},
                                {"type":"tool_result","content":diff}
                            ]),
                            stamp,
                        );
                    }
                }
            }
            _ => {}
        }
    }
}

fn codex<'a>(
    file: &Transcript,
    host: &str,
    full: bool,
    sink: Option<&'a mut MessageSink<'a>>,
) -> io::Result<(Value, usize, bool)> {
    let mut session = Session::new(file);
    session.sink = sink;
    let mut named = false;
    let mut seen = false;
    let mut hidden = false;
    let mut paginated = false;
    let mut previous: f64 = 0.0;
    let (bytes, skipped) = records(&file.path, RECORD_LIMIT, |line| {
        if hidden {
            return true;
        }
        let Ok(record) = serde_json::from_str::<Value>(line) else {
            return true;
        };
        let stamp = date(&record["timestamp"]);
        session.timeline(stamp);
        let payload = &record["payload"];
        let event = payload["type"].as_str();
        let kind = record["type"].as_str();
        if kind == Some("session_meta") && payload.is_object() && !seen {
            let thread = field(&payload["thread_source"])
                .or_else(|| field(&payload["threadSource"]))
                .map(str::to_ascii_lowercase);
            let source = field(&payload["source"]).or_else(|| {
                let map = payload["source"].as_object()?;
                (map.len() == 1).then(|| map.keys().next().expect("one key").as_str())
            });
            hidden = thread.as_deref() != Some("user")
                && (matches!(source, Some("subagent" | "internal"))
                    || matches!(
                        thread.as_deref(),
                        Some("subagent" | "guardian_review" | "memory_consolidation")
                    ));
            seen = true;
            paginated = payload["history_mode"] == "paginated";
            if let Some(id) = field(&payload["id"]) {
                session.id = id.to_owned();
            }
            session.title = ["title", "thread_name", "threadName"]
                .into_iter()
                .filter_map(|key| field(&payload[key]))
                .find_map(|text| normalized([text], 96));
            named = session.title.is_some();
            assign(&mut session.cwd, &payload["cwd"]);
            session.branch = field(&payload["git"]["branch"])
                .or_else(|| field(&payload["git"]["current_branch"]))
                .map(str::to_owned);
            return true;
        }
        if kind == Some("turn_context") {
            assign(&mut session.cwd, &payload["cwd"]);
        }
        if kind == Some("turn_context") || kind == Some("event_msg") && event == Some("token_count")
        {
            if let Some(model) = [
                &payload["model"],
                &payload["model_name"],
                &payload["metadata"]["model"],
                &payload["info"]["model"],
            ]
            .into_iter()
            .find_map(field)
            {
                session.model = Some(model.to_owned());
            }
        }
        if kind == Some("event_msg") && event == Some("token_count") {
            if let Some(total) = codex_usage(&payload["info"]["total_token_usage"]) {
                session.tokens += (total - previous).max(0.0);
                previous = total;
            } else if let Some(last) = codex_usage(&payload["info"]["last_token_usage"]) {
                session.tokens += last;
                previous += last;
            }
            return true;
        }
        if (paginated && kind == Some("event_msg")) || (!paginated && kind == Some("response_item"))
        {
            codex_tool(&mut session, kind, payload, stamp);
        }
        let (role, content, current_prompt) = match (kind, event) {
            (Some("response_item"), Some("message")) if !paginated => (
                payload["role"]
                    .as_str()
                    .filter(|role| matches!(*role, "assistant" | "user"))
                    .unwrap_or("unknown"),
                &payload["content"],
                false,
            ),
            (Some("event_msg"), Some("user_message" | "agent_message")) => (
                if event == Some("user_message") {
                    "user"
                } else {
                    "assistant"
                },
                &payload["message"],
                true,
            ),
            (Some("event_msg"), Some("item_completed")) if paginated => {
                let item = &payload["item"];
                let role = match item["type"].as_str() {
                    Some("UserMessage" | "user_message") => "user",
                    Some("AgentMessage" | "agent_message") => "assistant",
                    _ => return true,
                };
                (role, &item["content"], true)
            }
            _ => return true,
        };
        session.count += 1;
        if role == "user" {
            if current_prompt {
                let prompt = if event == Some("user_message") {
                    content.as_str().and_then(status_prompt)
                } else {
                    normalized(parts(content).filter_map(title_part), 220)
                        .as_deref()
                        .and_then(status_prompt)
                };
                if let Some(prompt) = prompt {
                    session.last = Some(prompt);
                }
            }
            if session.title.is_none() {
                session.title = text_title(content);
            }
            if full && session.first.is_none() {
                session.first = first_prompt(content);
            }
        }
        session.preview(role, content, stamp);
        true
    })?;
    if hidden {
        return Ok((Value::Null, bytes, skipped));
    }
    let home = codex_home(file);
    if seen {
        if let Some(home) = home {
            let _ = records(&home.join("session_index.jsonl"), RECORD_LIMIT, |line| {
                if let Ok(record) = serde_json::from_str::<Value>(line) {
                    if record["id"] == session.id {
                        if let Some(title) =
                            field(&record["thread_name"]).and_then(|text| normalized([text], 96))
                        {
                            session.title = Some(title);
                            named = true;
                        }
                    }
                }
                true
            });
        }
    }
    let default_home = std::env::var_os("HOME").map(|home| Path::new(&home).join(".codex"));
    let pinned = home.filter(|home| Some(*home) != default_home.as_deref());
    let command = format!("codex resume {}", quote(&session.id));
    let mut row = session.finish_provider(
        file,
        host,
        "codex",
        label("codex"),
        command,
        Some(if named { "named" } else { "fallback" }),
    );
    if let Some(home) = pinned {
        row["codexHome"] = home.to_string_lossy().into();
        let env = format!("CODEX_HOME={}", quote(&home.to_string_lossy()));
        let command = row["resumeCommand"].as_str().unwrap_or_default();
        row["resumeCommand"] = if let Some((cwd, invoked)) = command.split_once(" && ") {
            format!("{cwd} && {env} {invoked}").into()
        } else {
            format!("{env} {command}").into()
        };
    }
    Ok((row, bytes, skipped))
}

fn gemini_message(session: &mut Session, message: &Value, full: bool) {
    static CONTEXT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\*\*Workspace Directories:\*\*\s*\n\s*- (.+)").unwrap());
    let at = date(&message["timestamp"]);
    session.timeline(at);
    let content = &message["content"];
    match message["type"].as_str() {
        Some("user") => {
            if let Some(text) =
                field(&content[0]["text"]).filter(|text| text.starts_with("<session_context>"))
            {
                if session.cwd.is_none() {
                    session.cwd = CONTEXT
                        .captures(text)
                        .and_then(|capture| capture.get(1))
                        .map(|capture| capture.as_str().trim().to_owned());
                }
                return;
            }
            session.count += 1;
            if session.title.is_none() {
                session.title = text_title(content);
            }
            if full && session.first.is_none() {
                session.first = first_prompt(content);
            }
            session.preview("user", content, at);
        }
        Some("gemini") => {
            session.count += 1;
            session.preview("assistant", content, at);
            assign(&mut session.model, &message["model"]);
            session.tokens += tokens(&message["tokens"]);
        }
        _ => {}
    }
}

fn gemini_snapshot(session: &mut Session, record: &Value) {
    if let Some(id) = field(&record["sessionId"]) {
        session.id = id.to_owned();
    }
    session.timeline(date(&record["startTime"]));
    session.timeline(date(&record["lastUpdated"]));
}

fn gemini(file: &Transcript, full: bool, session: &mut Session) -> io::Result<(usize, bool)> {
    if file
        .path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl"))
    {
        let mut latest: Option<(String, f64, bool)> = None;
        return records(&file.path, RECORD_LIMIT, |line| {
            let Ok(record) = serde_json::from_str::<Value>(line) else {
                return true;
            };
            if record["$set"].is_object() {
                session.timeline(date(&record["$set"]["lastUpdated"]));
                return true;
            }
            gemini_snapshot(session, &record);
            let id = field(&record["id"]);
            let has_text = text_title(&record["content"]).is_some();
            let total = if record["type"] == "gemini" {
                tokens(&record["tokens"])
            } else {
                0.0
            };
            if let Some(previous) = latest.as_mut().filter(|prior| Some(prior.0.as_str()) == id) {
                session.tokens += total - previous.1;
                if has_text && !previous.2 && record["type"] == "gemini" {
                    session.preview("assistant", &record["content"], date(&record["timestamp"]));
                }
                previous.1 = total;
                previous.2 |= has_text;
            } else {
                gemini_message(session, &record, full);
                if let Some(id) = id {
                    latest = Some((id.to_owned(), total, has_text));
                }
            }
            true
        });
    }
    let mut bytes = Vec::new();
    File::open(&file.path)?
        .take(64 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 64 * 1024 * 1024 {
        return Ok((bytes.len(), true));
    }
    let record: Value = serde_json::from_slice(&bytes).map_err(io::Error::other)?;
    gemini_snapshot(session, &record);
    for message in record["messages"].as_array().into_iter().flatten() {
        gemini_message(session, message, full);
    }
    Ok((bytes.len(), false))
}

pub fn omp_children(path: &Path) -> impl Iterator<Item = fs::DirEntry> {
    fs::read_dir(path.with_extension(""))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
            entry.file_type().is_ok_and(|kind| kind.is_file())
                && entry
                    .path()
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl"))
        })
}

fn graph(
    file: &Transcript,
    full: bool,
    session: &mut Session,
    agent: &mut &str,
) -> io::Result<(usize, bool)> {
    let mut named: Option<(String, bool, Option<_>)> = None;
    let mut fallback = None;
    let result = records(&file.path, RECORD_LIMIT, |line| {
        let Ok(record) = serde_json::from_str::<Value>(line) else {
            return true;
        };
        let kind = record["type"].as_str();
        if *agent == "pi"
            && ((kind == Some("title") && record["v"] == 1)
                || record["runtime"].is_object()
                || kind == Some("model_change")
                    && record.get("modelId").is_none()
                    && field(&record["model"]).is_some())
        {
            *agent = "omp";
        }
        let at = date(&record["timestamp"]);
        session.timeline(at);
        let legacy = kind == Some("session_info");
        if *agent == "pi" && legacy && field(&record["name"]).is_none() {
            named = None;
        } else if let Some(title) = field(&record[if legacy { "name" } else { "title" }])
            .filter(|_| {
                legacy
                    || matches!(kind, Some("session" | "title_change"))
                    || kind == Some("title") && record["v"] == 1
            })
            .and_then(|text| normalized([text], 96))
        {
            let source = if legacy {
                Some("user")
            } else {
                record
                    .get("source")
                    .or_else(|| record.get("titleSource"))
                    .and_then(Value::as_str)
            };
            let user = source == Some("user");
            let stamp = if kind == Some("title") {
                date(&record["updatedAt"])
            } else {
                at
            };
            if matches!(source, None | Some("auto" | "user"))
                && named.as_ref().is_none_or(|(_, previous_user, previous)| {
                    (!previous_user || user)
                        && (*previous_user != user
                            || stamp.zip(*previous).is_none_or(|(new, old)| new >= old))
                })
            {
                named = Some((title, user, stamp));
            }
        }
        match kind {
            Some("session") => {
                if let Some(id) = field(&record["id"]) {
                    session.id = id.to_owned();
                }
                assign(&mut session.cwd, &record["cwd"]);
            }
            Some("model_change") => {
                let model = if field(&record["modelId"]).is_some() {
                    &record["modelId"]
                } else {
                    &record["model"]
                };
                assign(&mut session.model, model);
            }
            Some("message") => {
                let message = &record["message"];
                if let Some(role @ ("user" | "assistant")) = message["role"].as_str() {
                    let content = &message["content"];
                    session.count += 1;
                    if role == "user" {
                        if fallback.is_none() {
                            fallback = text_title(content);
                        }
                        if full && session.first.is_none() {
                            session.first = first_prompt(content);
                        }
                    } else {
                        assign(&mut session.model, &message["model"]);
                        session.tokens += tokens(&message["usage"]);
                    }
                    session.preview(role, content, at);
                }
            }
            _ => {}
        }
        true
    });
    session.title = named.map(|entry| entry.0).or(fallback);
    result
}

pub fn parse_provider(
    requested_agent: &str,
    file: &Transcript,
    host: &str,
    full: bool,
) -> io::Result<(Value, usize, bool)> {
    parse_with_sink(requested_agent, file, host, full, None)
}

pub fn parse_with_sink<'a>(
    requested_agent: &str,
    file: &Transcript,
    host: &str,
    full: bool,
    sink: Option<&'a mut MessageSink<'a>>,
) -> io::Result<(Value, usize, bool)> {
    let mut agent = requested_agent;
    if agent == "codex" {
        return codex(file, host, full, sink);
    }
    if agent == "antigravity" {
        return antigravity(file, host, full, sink);
    }
    let mut session = Session::new(file);
    session.sink = sink;
    let (bytes, skipped) = match agent {
        "gemini" => gemini(file, full, &mut session)?,
        "opencode" => crate::opencode::read(file, full, &mut session)?,
        "pi" | "omp" => graph(file, full, &mut session, &mut agent)?,
        _ => return Err(io::ErrorKind::Unsupported.into()),
    };
    let invocation = match agent {
        "gemini" => format!("gemini --resume {}", quote(&session.id)),
        "pi" => format!("pi --session {}", quote(&session.id)),
        "omp" => format!("omp --resume {}", quote(&file.path.to_string_lossy())),
        "opencode" => format!("opencode --session {}", quote(&session.id)),
        _ => return Err(io::ErrorKind::Unsupported.into()),
    };
    let mut row = session.finish_provider(file, host, agent, label(agent), invocation, None);
    if agent == "omp" && host == "local" {
        row["subagentTranscriptCount"] = omp_children(&file.path).count().into();
    }
    Ok((row, bytes, skipped))
}
