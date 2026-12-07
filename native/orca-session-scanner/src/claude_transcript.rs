use crate::claude_text::{
    assistant_text, cut, decoded_part, field, first_prompt, harness, harness_title, normalized,
    parts, status_prompt, title_part, trim,
};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Deserialize;
use serde_json::{json, value::RawValue, Value};
use std::fs::{self, File, Metadata};
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub const RECORD_LIMIT: usize = 10 * 1024 * 1024;

#[derive(Clone)]
pub struct Transcript {
    pub path: PathBuf,
    pub modified: SystemTime,
    pub agent: &'static str,
    pub root: Option<PathBuf>,
    /// Journal lastSequence; the version stamp that replaces a stat size for journal rows.
    pub revision: Option<i64>,
}

impl Transcript {
    pub fn new(path: PathBuf, stat: &Metadata) -> io::Result<Self> {
        Ok(Self {
            path,
            modified: stat.modified()?,
            agent: "claude",
            root: None,
            revision: None,
        })
    }

    pub fn id(&self) -> &str {
        let stem = self
            .path
            .file_stem()
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        stem.get(stem.len().saturating_sub(36)..)
            .filter(|suffix| {
                suffix.len() == 36
                    && suffix.bytes().enumerate().all(|(i, c)| {
                        if matches!(i, 8 | 13 | 18 | 23) {
                            c == b'-'
                        } else {
                            c.is_ascii_hexdigit()
                        }
                    })
            })
            .unwrap_or(stem)
    }

    pub fn modified_ms(&self) -> f64 {
        let seconds = DateTime::<Utc>::from(self.modified);
        seconds.timestamp() as f64 * 1000.0 + f64::from(seconds.timestamp_subsec_nanos()) / 1e6
    }

    pub fn modified_iso(&self) -> String {
        DateTime::from_timestamp_millis(self.modified_ms() as i64)
            .map(iso)
            .unwrap_or_default()
    }
}

pub type MessageSink<'a> = dyn FnMut(&str, &str, Option<&str>) -> bool + 'a;

#[derive(Default)]
pub struct Session<'a> {
    pub id: String,
    pub title: Option<String>,
    generated_title: Option<String>,
    user_title: Option<String>,
    meta_title: Option<String>,
    after_command_caveat: bool,
    pub cwd: Option<String>,
    pub branch: Option<String>,
    pub model: Option<String>,
    pub first: Option<String>,
    pub last: Option<String>,
    pub created: Option<DateTime<Utc>>,
    pub updated: Option<DateTime<Utc>>,
    pub count: usize,
    pub tokens: f64,
    queued: usize,
    previews: Vec<Value>,
    truncated: bool,
    pub sink: Option<&'a mut MessageSink<'a>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record<'a> {
    #[serde(rename = "type", default)]
    kind: Value,
    #[serde(default)]
    session_id: Value,
    #[serde(default)]
    timestamp: Value,
    #[serde(default)]
    cwd: Value,
    #[serde(default)]
    git_branch: Value,
    #[serde(default)]
    custom_title: Value,
    #[serde(default)]
    ai_title: Value,
    #[serde(default)]
    agent_name: Value,
    #[serde(default)]
    operation: Value,
    #[serde(borrow)]
    content: Option<&'a RawValue>,
    #[serde(default)]
    last_prompt: Value,
    #[serde(default)]
    is_meta: Value,
    #[serde(borrow)]
    message: Option<&'a RawValue>,
}

#[derive(Deserialize, Default)]
struct Message<'a> {
    #[serde(borrow)]
    content: Option<&'a RawValue>,
    #[serde(default)]
    model: Value,
    #[serde(default)]
    usage: Value,
}

fn raw_value(raw: Option<&RawValue>) -> Value {
    raw.and_then(|raw| serde_json::from_str(raw.get()).ok())
        .unwrap_or_default()
}

pub fn indexed_messages(
    file: &Transcript,
    mut emit: impl FnMut(&str, &str, Option<&str>) -> bool,
) -> io::Result<()> {
    records(&file.path, RECORD_LIMIT, |line| {
        let Ok(record) = serde_json::from_str::<Record>(line) else {
            return true;
        };
        let Some(role @ ("user" | "assistant")) = record.kind.as_str() else {
            return true;
        };
        let message = record
            .message
            .and_then(|raw| serde_json::from_str::<Message>(raw.get()).ok())
            .unwrap_or_default();
        let content = raw_value(message.content);
        let timestamp = date(&record.timestamp).map(iso);
        emit_content(role, &content, timestamp.as_deref(), &mut emit)
    })?;
    Ok(())
}

pub fn emit_content(
    role: &str,
    content: &Value,
    timestamp: Option<&str>,
    emit: &mut MessageSink<'_>,
) -> bool {
    let mut prose = Vec::new();
    let mut tools = Vec::new();
    for part in parts(content) {
        if let Some(text) = part.as_str() {
            prose.push(text);
            continue;
        }
        let kind = part["type"].as_str().map(str::to_ascii_lowercase);
        let kind = kind.as_deref();
        let has_string = |key: &str| part[key].as_str().is_some_and(|s| !s.is_empty());
        if kind == Some("tool_use")
            || has_string("id") && has_string("name") && part.get("input").is_some()
        {
            let input = &part["input"];
            let argument = input.as_str().or_else(|| {
                [
                    "command",
                    "cmd",
                    "file_path",
                    "path",
                    "pattern",
                    "query",
                    "description",
                ]
                .into_iter()
                .filter_map(|key| input[key].as_str())
                .find(|value| !trim(value).is_empty())
            });
            let name = part["name"]
                .as_str()
                .map(trim)
                .filter(|name| !name.is_empty());
            let argument = argument
                .filter(|value| !trim(value).is_empty())
                .map(|value| cut(value, 2000));
            match (name, argument) {
                (Some(name), Some(argument)) => tools.push(format!("{name}: {argument}")),
                (Some(text), None) | (None, Some(text)) => tools.push(text.to_owned()),
                (None, None) => {}
            }
        } else if kind == Some("tool_result") || has_string("tool_use_id") {
            let result = &part["content"];
            let mut output = Vec::new();
            for item in parts(result) {
                if let Some(text) = item.as_str().or_else(|| item["text"].as_str()) {
                    if !text.is_empty() {
                        output.push(text.to_owned());
                    }
                } else if kind != Some("tool_result") && !item.is_null() {
                    output.push(
                        item["content"]
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| item.to_string()),
                    );
                }
            }
            if !output.is_empty()
                && (kind != Some("tool_result") || result.is_array() || result.is_string())
            {
                tools.push(output.join("\n"));
            }
        } else if let Some(text) = (match kind {
            Some("thinking" | "reasoning") => part["text"]
                .as_str()
                .or_else(|| {
                    (kind == Some("thinking") && part["redacted"] != true)
                        .then(|| part["thinking"].as_str())
                        .flatten()
                })
                .or_else(|| part["content"].as_str()),
            Some("text" | "input_text" | "output_text") | None => {
                part["text"].as_str().or_else(|| part["content"].as_str())
            }
            _ => None,
        })
        .filter(|text| !text.is_empty())
        {
            prose.push(text);
        }
    }
    emit(role, &prose.join("\n"), timestamp)
        && tools.iter().all(|text| emit("tool", text, timestamp))
}

pub fn iso(value: DateTime<Utc>) -> String {
    value.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn date(value: &Value) -> Option<DateTime<Utc>> {
    let text = field(value)?;
    DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|time| time.with_timezone(&Utc))
        .or_else(|| {
            chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d")
                .ok()?
                .and_hms_opt(0, 0, 0)
                .map(|time| time.and_utc())
        })
}

pub fn records(
    path: &Path,
    limit: usize,
    consume: impl FnMut(&str) -> bool,
) -> io::Result<(usize, bool)> {
    let file = File::open(path)?;
    if path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zst"))
    {
        let mut decoder = zstd::stream::read::Decoder::new(file)?;
        decoder.window_log_max(24)?;
        return read_records(BufReader::with_capacity(64 * 1024, decoder), limit, consume);
    }
    read_records(BufReader::with_capacity(64 * 1024, file), limit, consume)
}

fn read_records(
    mut reader: impl BufRead,
    limit: usize,
    mut consume: impl FnMut(&str) -> bool,
) -> io::Result<(usize, bool)> {
    let mut line = Vec::new();
    let mut bytes = 0;
    let mut skipped = false;
    let mut discard = false;
    loop {
        let buffer = reader.fill_buf()?;
        if buffer.is_empty() {
            if !discard && !line.is_empty() {
                consume(&String::from_utf8_lossy(&line));
            }
            return Ok((bytes, skipped));
        }
        let newline = memchr::memchr(b'\n', buffer);
        if let Some(end) = newline.filter(|end| line.is_empty() && !discard && *end <= limit) {
            let keep_reading = consume(&String::from_utf8_lossy(&buffer[..end]));
            reader.consume(end + 1);
            bytes += end + 1;
            if !keep_reading {
                return Ok((bytes, skipped));
            }
            continue;
        }
        let count = newline.unwrap_or(buffer.len());
        if !discard && count <= limit.saturating_sub(line.len()) {
            line.extend_from_slice(&buffer[..count]);
        } else {
            discard = true;
            skipped = true;
            line.clear();
        }
        let consumed = count + usize::from(newline.is_some());
        bytes += consumed;
        reader.consume(consumed);
        if newline.is_some() {
            if !discard && !consume(&String::from_utf8_lossy(&line)) {
                return Ok((bytes, skipped));
            }
            line.clear();
            discard = false;
        }
    }
}

impl Session<'_> {
    pub fn mark_preview_truncated(&mut self) {
        self.truncated = true;
    }
    pub fn new(file: &Transcript) -> Self {
        Self {
            id: file.id().to_owned(),
            ..Self::default()
        }
    }

    pub fn timeline(&mut self, time: Option<DateTime<Utc>>) {
        if let Some(time) = time {
            self.created = Some(self.created.map_or(time, |prior| prior.min(time)));
            self.updated = Some(self.updated.map_or(time, |prior| prior.max(time)));
        }
    }

    pub fn capture_content(&mut self, role: &str, content: &Value, time: Option<DateTime<Utc>>) {
        if let Some(sink) = self.sink.as_deref_mut() {
            emit_content(role, content, time.map(iso).as_deref(), sink);
        }
    }

    pub fn preview(&mut self, role: &str, content: &Value, time: Option<DateTime<Utc>>) {
        self.capture_content(role, content, time);
        let parts = parts(content).filter_map(decoded_part);
        let text = if role == "assistant" {
            let visible: Vec<_> = parts.map(assistant_text).collect();
            normalized(visible.iter().map(|part| part.as_ref()), 220)
        } else {
            normalized(parts, 220)
        };
        if let Some(text) = text {
            if self.previews.len() == 5 {
                self.previews.remove(0);
                self.truncated = true;
            }
            self.previews
                .push(json!({"role":role,"text":text,"timestamp":time.map(iso)}));
        }
    }

    pub fn finish_provider(
        mut self,
        file: &Transcript,
        host: &str,
        agent: &str,
        label: &str,
        invocation: String,
        title_kind: Option<&str>,
    ) -> Value {
        let title = self
            .title
            .take()
            .unwrap_or_else(|| format!("{label} {}", cut(&self.id, 8)));
        self.render(file, host, agent, title, title_kind, invocation)
    }

    fn consume(&mut self, line: &str, full_prompt: bool) {
        let Ok(record) = serde_json::from_str::<Record>(line) else {
            return;
        };
        if let Some(id) = field(&record.session_id) {
            self.id = id.to_owned();
        }
        let at = date(&record.timestamp);
        if let Some(at) = at {
            let at = DateTime::from_timestamp_millis(at.timestamp_millis()).unwrap_or(at);
            self.created = Some(self.created.map_or(at, |old| old.min(at)));
            self.updated = Some(self.updated.map_or(at, |old| old.max(at)));
        }
        if self.cwd.is_none() {
            self.cwd = field(&record.cwd).map(str::to_owned);
        }
        if (field(&record.timestamp).is_none()
            || at.is_some_and(|at| at >= self.updated.unwrap_or(at)))
            && field(&record.git_branch).is_some()
        {
            self.branch = field(&record.git_branch).map(str::to_owned);
        }
        match record.kind.as_str() {
            Some("custom-title") => {
                self.title = field(&record.custom_title).and_then(|s| normalized([s], 96))
            }
            Some("ai-title") => {
                if let Some(title) = field(&record.ai_title).and_then(|s| normalized([s], 96)) {
                    self.generated_title = Some(title);
                }
            }
            Some("agent-name") if self.generated_title.is_none() && self.meta_title.is_none() => {
                self.meta_title = field(&record.agent_name).and_then(|s| normalized([s], 96));
            }
            Some("queue-operation") => match record.operation.as_str() {
                Some("enqueue") if field(&raw_value(record.content)).is_some() => self.queued += 1,
                Some("remove" | "dequeue") => self.queued = self.queued.saturating_sub(1),
                _ => {}
            },
            Some("last-prompt") => {
                if let Some(prompt) = record.last_prompt.as_str().and_then(status_prompt) {
                    self.last = Some(prompt);
                }
            }
            Some(role @ ("user" | "assistant")) => {
                self.count += 1;
                let message = record
                    .message
                    .and_then(|raw| serde_json::from_str::<Message>(raw.get()).ok())
                    .unwrap_or_default();
                let content = raw_value(message.content);
                if role == "user" {
                    self.user(&content, record.is_meta == true, full_prompt);
                } else {
                    if let Some(model) = field(&message.model) {
                        self.model = Some(model.to_owned());
                    }
                    self.tokens += [
                        "input_tokens",
                        "output_tokens",
                        "cache_read_input_tokens",
                        "cache_creation_input_tokens",
                    ]
                    .iter()
                    .filter_map(|key| message.usage[key].as_f64())
                    .sum::<f64>();
                }
                let time = at.or_else(|| {
                    let numeric = record.timestamp.as_f64().filter(|n| *n > 0.0)?;
                    let ms = if numeric > 1_000_000_000_000.0 {
                        numeric
                    } else {
                        numeric * 1000.0
                    };
                    DateTime::from_timestamp_millis(ms as i64)
                });
                self.preview(role, &content, time);
            }
            _ => {}
        }
    }

    fn user(&mut self, content: &Value, meta: bool, full_prompt: bool) {
        let title = if content.is_string() || content.is_array() {
            normalized(parts(content).filter_map(title_part), 96)
        } else {
            None
        };
        let injected = title.as_deref().is_some_and(harness);
        if full_prompt && !meta && !injected && self.first.is_none() {
            self.first = first_prompt(content);
        }
        let after_caveat = self.after_command_caveat;
        self.after_command_caveat = injected
            && title
                .as_deref()
                .is_some_and(|t| t.starts_with("<local-command-caveat"));
        if let Some(title) = title {
            if !meta && !injected {
                self.user_title.get_or_insert(title);
            } else if !injected {
                self.meta_title.get_or_insert(title);
            } else if !after_caveat && self.meta_title.is_none() {
                self.meta_title = harness_title(content.as_str().unwrap_or(&title));
            }
        }
    }

    fn finish(mut self, file: &Transcript, host: &str) -> Value {
        let title_kind = if self.title.is_some() || self.generated_title.is_some() {
            "named"
        } else {
            "fallback"
        };
        let title = self
            .title
            .take()
            .or(self.generated_title.take())
            .or(self.user_title.take())
            .or(self.meta_title.take())
            .unwrap_or_else(|| generated_title(&self.id));
        let command = format!("claude --resume {}", quote(&self.id));
        self.render(file, host, "claude", title, Some(title_kind), command)
    }

    fn render(
        self,
        file: &Transcript,
        host: &str,
        agent: &str,
        title: String,
        title_kind: Option<&str>,
        command: String,
    ) -> Value {
        let path = file.path.to_string_lossy();
        let command = self.cwd.as_deref().map_or_else(
            || command.clone(),
            |cwd| format!("cd {} && {command}", quote(cwd)),
        );
        let mut session = json!({
            "id": format!("{host}:{agent}:{}:{path}", self.id),
            "executionHostId": host, "agent": agent, "sessionId": self.id,
            "title": title, "cwd": self.cwd, "branch": self.branch,
            "model": self.model, "filePath": path, "codexHome": null,
            "createdAt": self.created.map(iso), "updatedAt": self.updated.map(iso),
            "modifiedAt": file.modified_iso(), "messageCount": self.count, "totalTokens": self.tokens,
            "previewMessages": self.previews, "queuedMessageCount": self.queued,
            "subagentTranscriptCount": if agent == "claude" {children(file).count()} else {0},
            "resumeCommand": command, "subagent": null
        });
        if let Some(kind) = title_kind {
            session["titleKind"] = json!(kind);
        }
        if self.truncated {
            session["previewMessagesTruncated"] = json!(true);
        }
        if let Some(last) = self.last {
            session["lastUserPrompt"] = json!(last);
        }
        if let Some(first) = self.first {
            session["firstUserPrompt"] = json!(first);
        }
        session
    }
}

pub fn quote(value: &str) -> String {
    let mut parts = value.split_inclusive(['\'', '\\']);
    let mut output = String::new();
    for part in &mut parts {
        let literal = part.trim_end_matches(['\'', '\\']);
        if !literal.is_empty() {
            output.push_str(&format!("'{literal}'"));
        }
        match &part[literal.len()..] {
            "'" => output.push_str("\"'\""),
            "\\" => output.push_str("\"\\\\\""),
            _ => {}
        }
    }
    if output.is_empty() {
        output.push_str("''");
    }
    output
}

pub fn generated_title(id: &str) -> String {
    format!("Claude {}", cut(id, 8))
}

pub fn parse(
    file: &Transcript,
    host: &str,
    full_prompt: bool,
    bounded: bool,
) -> io::Result<(Value, usize, bool)> {
    let mut session = Session::new(file);
    let (bytes, skipped) = records(
        &file.path,
        if bounded { RECORD_LIMIT } else { usize::MAX },
        |line| {
            session.consume(line, full_prompt);
            true
        },
    )?;
    Ok((session.finish(file, host), bytes, skipped))
}

pub fn children(parent: &Transcript) -> impl Iterator<Item = fs::DirEntry> {
    let dir = parent.path.with_extension("").join("subagents");
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
            entry.file_type().is_ok_and(|kind| kind.is_file())
                && entry.file_name().to_str().is_some_and(|name| {
                    name.starts_with("agent-") && name.to_ascii_lowercase().ends_with(".jsonl")
                })
        })
}

pub fn sort_time(row: &Value) -> &str {
    row["updatedAt"]
        .as_str()
        .or_else(|| row["modifiedAt"].as_str())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::records;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn discards_oversized_records_and_keeps_the_unterminated_tail() -> std::io::Result<()> {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "orca-claude-records-{}-{suffix}",
            std::process::id()
        ));
        let oversized = "x".repeat(70_000);
        let data = format!("ok\n{oversized}\nend");
        fs::write(&path, &data)?;
        let mut lines = Vec::new();
        let result = records(&path, 3, |line| {
            lines.push(line.to_owned());
            true
        });
        fs::remove_file(path)?;
        assert_eq!(result?, (data.len(), true));
        assert_eq!(lines, ["ok", "end"]);
        Ok(())
    }
}
