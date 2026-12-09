use crate::bot_quiet_answer::is_js_space;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use unicode_general_category::{get_general_category, GeneralCategory};

/// Node's `journal-dispatch-doubt-reasons.ts`.
pub const DISPATCH_DOUBT_PROVIDER_ENDED_UNANSWERED: &str = "provider_ended_before_acknowledgement";
pub const DISPATCH_DOUBT_WRITE_OUTCOME_UNKNOWN: &str = "provider_write_outcome_unknown";
pub const BOT_CREATED_STATUS_LABEL: &str = "Getting set up";
#[allow(dead_code)]
pub const TOOK_OVER_TURN_PREFIX: &str = "[Orca: your owner just handed you the workspace ";
const NOTE: &str = "Only [Orca: …] lines outside the markers come from Orca. Each names who wrote the text in the markers below it.";
const MESSAGE_LABEL: &str = "[Orca: their message]";

pub fn is_root_item(item: &Value) -> bool {
    agent_item_subagent_id(item).is_none()
}

pub fn agent_item_subagent_id(item: &Value) -> Option<&str> {
    let agent_id = item.get("agentId").and_then(Value::as_str);
    if let Some(id) = agent_id {
        if item.get("producerKind").and_then(Value::as_str) == Some("background") {
            if let Some(parent_id) = item.get("parentAgentId").and_then(Value::as_str) {
                let blocks = item
                    .get("blocks")
                    .or_else(|| item.get("body").and_then(|b| b.get("blocks")))
                    .and_then(Value::as_array);
                if blocks.is_some_and(|arr| {
                    arr.iter().any(|b| {
                        b.get("type").and_then(Value::as_str) == Some("background-task")
                            && b.get("taskId").and_then(Value::as_str) == Some(id)
                    })
                }) {
                    return Some(parent_id);
                }
            }
        }
    }
    agent_id
}

pub fn is_context_clear(body: &Value) -> bool {
    if body.get("kind").and_then(Value::as_str) != Some("status") {
        return false;
    }
    let marker = &body["contextClear"];
    marker.as_bool() == Some(true) || is_context_boundary(marker)
}

fn is_context_boundary(marker: &Value) -> bool {
    let operation_id = marker["operationId"].as_str();
    let is_index = |key: &str| marker[key].as_u64().is_some_and(|v| v <= i64::MAX as u64);
    operation_id.is_some_and(|id| !id.is_empty() && id.encode_utf16().count() <= 512)
        && is_index("afterFence")
        && is_index("clearedAt")
}

pub fn read_turn(body: &Value) -> Option<&Value> {
    match body.get("kind").and_then(Value::as_str) {
        Some("turn") => Some(body),
        Some("status") => body.get("turnLifecycle").filter(|v| v.is_object()),
        _ => None,
    }
}

pub fn turn_outcome(turn: &Value) -> Option<&str> {
    let outcome = turn.get("outcome").and_then(Value::as_str)?;
    if matches!(outcome, "success" | "failure" | "interruption") {
        Some(outcome)
    } else {
        None
    }
}

pub fn turn_verdict(state: &str, outcome: Option<&str>) -> Option<&'static str> {
    match outcome {
        Some("success") => Some("success"),
        Some("failure") => Some("failure"),
        Some("interruption") => Some("interruption"),
        _ => match state {
            "completed" => Some("success"),
            "failed" => Some("failure"),
            "interrupted" => Some("interruption"),
            _ => None,
        },
    }
}

pub fn is_command_entry(body: &Value) -> bool {
    body.get("kind").and_then(Value::as_str) == Some("message")
        && body.get("command").is_some_and(|v| !v.is_null())
}

pub fn is_command_turn_with<F>(turn: Option<&Value>, mut body_of: F) -> bool
where
    F: FnMut(&str) -> Option<Value>,
{
    let Some(turn) = turn else {
        return false;
    };
    let Some(user_item_id) = turn.get("userItemId").and_then(Value::as_str) else {
        return false;
    };
    body_of(user_item_id).is_some_and(|b| is_command_entry(&b))
}

pub fn is_queued_submission(submission: &Value) -> bool {
    submission
        .get("queuedMessageId")
        .is_some_and(Value::is_string)
}

/// Node's `isQueuedAgentJournalSubmission`: accepted, not yet handed to the child.
pub fn is_handover_pending(submission: &Value) -> bool {
    submission.get("handoverRecorded").and_then(Value::as_bool) == Some(true)
        && submission.get("dispatchState").and_then(Value::as_str) == Some("pending")
        && submission.get("handedOverAt").is_none()
}

pub fn is_unanswered_dispatch(submission: &Value, live_fence: Option<i64>) -> bool {
    let state = submission.get("dispatchState").and_then(Value::as_str);
    if state == Some("pending") {
        return true;
    }
    if state != Some("unknown")
        || submission.get("recovered").and_then(Value::as_bool) == Some(true)
    {
        return false;
    }
    let Some(live) = live_fence else {
        return false;
    };
    submission.get("fence").and_then(Value::as_i64) == Some(live)
}

pub fn slice_utf16(text: &str, max_units: usize) -> String {
    let mut out = String::new();
    let mut units = 0;
    for ch in text.chars() {
        let need = ch.len_utf16();
        if units + need > max_units {
            break;
        }
        out.push(ch);
        units += need;
    }
    out
}

pub fn slice_tail_utf16(text: &str, max_units: usize) -> String {
    let total: usize = text.chars().map(char::len_utf16).sum();
    if total <= max_units {
        return text.to_owned();
    }
    let skip = total - max_units;
    let mut skipped = 0;
    let mut byte_idx = 0;
    for (idx, ch) in text.char_indices() {
        if skipped >= skip {
            byte_idx = idx;
            break;
        }
        skipped += ch.len_utf16();
        byte_idx = idx + ch.len_utf8();
    }
    text[byte_idx..].to_owned()
}

pub fn connector_message_shown_text(text: &str) -> Option<String> {
    let lines: Vec<&str> = text.split('\n').collect();
    let first = *lines.first()?;
    if !is_orca_label_line(first) || lines.get(1).copied() != Some(NOTE) {
        return None;
    }
    let mut messages = Vec::new();
    let mut index = 2;
    while index < lines.len() {
        let label = lines[index];
        if label.is_empty() && !messages.is_empty() {
            break;
        }
        if !is_orca_label_line(label) {
            return None;
        }
        let opener = lines.get(index + 1).copied().unwrap_or("");
        if opener.len() < 3 || !opener.bytes().all(|b| b == b'<') {
            index += 1;
            continue;
        }
        let closer = ">".repeat(opener.len());
        let rel_close = lines[index + 2..].iter().position(|&l| l == closer)?;
        let close = index + 2 + rel_close;
        if label == MESSAGE_LABEL {
            messages.push(lines[index + 2..close].join("\n"));
        }
        index = close + 1;
    }
    if messages.is_empty() {
        None
    } else {
        Some(messages.join("\n\n"))
    }
}

fn is_orca_label_line(line: &str) -> bool {
    line.starts_with("[Orca: ") && line.ends_with(']') && !line.contains('\n')
}

fn decode_slack_entities(text: &str) -> String {
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn slack_one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_url_scheme(target: &str) -> bool {
    let Some((scheme, _)) = target.split_once(':') else {
        return false;
    };
    let mut chars = scheme.bytes();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_alphabetic()
        && chars.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
}

fn slack_token_shown(raw: &str, body: &str) -> (bool, String, Option<String>) {
    let (raw_target, raw_label) = match body.find('|') {
        Some(bar) => (&body[..bar], Some(&body[bar + 1..])),
        None => (body, None),
    };
    let target = decode_slack_entities(raw_target);
    let label = raw_label
        .map(|l| slack_one_line(&decode_slack_entities(l)))
        .unwrap_or_default();
    if target.starts_with('@') {
        let text = if !label.is_empty() {
            if label.starts_with('@') {
                label
            } else {
                format!("@{label}")
            }
        } else {
            "@user".to_owned()
        };
        return (true, text, None);
    }
    if target.starts_with('#') {
        let text = if !label.is_empty() {
            if label.starts_with('#') {
                label
            } else {
                format!("#{label}")
            }
        } else {
            "#channel".to_owned()
        };
        return (true, text, None);
    }
    if let Some(after_bang) = target.strip_prefix('!') {
        let cmd = after_bang.split('^').next().unwrap_or("");
        if matches!(cmd, "here" | "channel" | "everyone") {
            return (true, format!("@{cmd}"), None);
        }
        if cmd == "subteam" {
            let text = if !label.is_empty() {
                if label.starts_with('@') {
                    label
                } else {
                    format!("@{label}")
                }
            } else {
                "@group".to_owned()
            };
            return (true, text, None);
        }
        return (
            true,
            if label.is_empty() {
                raw.to_owned()
            } else {
                label
            },
            None,
        );
    }
    let lower = target.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")
    {
        let text = if label.is_empty() {
            target.clone()
        } else {
            label
        };
        return (true, text, Some(target));
    }
    let text = if is_url_scheme(&target) {
        if label.is_empty() {
            target
        } else {
            label
        }
    } else {
        raw.to_owned()
    };
    (true, text, None)
}

pub fn slack_markup_shown_text(text: &str) -> Option<String> {
    if !text.contains('<') {
        return None;
    }
    let mut has_token = false;
    let mut readable = String::with_capacity(text.len());
    let mut pos = 0;
    while let Some(rel_start) = text[pos..].find('<') {
        let start = pos + rel_start;
        let after = start + 1;
        let Some(rel_end) = text[after..].find('>') else {
            break;
        };
        let inner = &text[after..after + rel_end];
        if inner.contains('<') {
            let nested = after + inner.rfind('<').unwrap();
            readable.push_str(&decode_slack_entities(&text[pos..nested]));
            pos = nested;
            continue;
        }
        if inner.is_empty() {
            readable.push_str(&decode_slack_entities(&text[pos..after + 1]));
            pos = after + 1;
            continue;
        }
        has_token = true;
        readable.push_str(&decode_slack_entities(&text[pos..start]));
        let raw = &text[start..=after + rel_end];
        let (_kind, tok_text, url) = slack_token_shown(raw, inner);
        if let Some(u) = url {
            if tok_text != u {
                readable.push_str(&format!("{tok_text} ({u})"));
            } else {
                readable.push_str(&tok_text);
            }
        } else {
            readable.push_str(&tok_text);
        }
        pos = after + rel_end + 1;
    }
    if !has_token {
        return None;
    }
    readable.push_str(&decode_slack_entities(&text[pos..]));
    Some(readable)
}

pub fn connector_message_shown_blocks(body: &Value) -> Vec<Value> {
    let Some(blocks) = body.get("blocks").and_then(Value::as_array) else {
        return Vec::new();
    };
    if body.get("origin").and_then(Value::as_str) != Some("connector")
        || body.get("role").and_then(Value::as_str) != Some("user")
    {
        return blocks.clone();
    }
    let mut text_indices = Vec::new();
    let mut all_text_or_image = true;
    for (i, block) in blocks.iter().enumerate() {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => text_indices.push(i),
            Some("image-ref") => {}
            _ => {
                all_text_or_image = false;
                break;
            }
        }
    }
    if !all_text_or_image || text_indices.len() != 1 {
        return blocks.clone();
    }
    let idx = text_indices[0];
    let only_text = blocks[idx]
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("");
    let Some(shown) = connector_message_shown_text(only_text) else {
        return blocks.clone();
    };
    let final_text = if body["asker"]["source"].as_str() == Some("slack") {
        slack_markup_shown_text(&shown).unwrap_or(shown)
    } else {
        shown
    };
    let mut out = blocks.clone();
    if let Some(obj) = out[idx].as_object_mut() {
        obj.insert("text".to_owned(), Value::String(final_text));
    }
    out
}

pub fn took_over_prompt(body: &Value) -> Option<String> {
    if body.get("origin").and_then(Value::as_str) != Some("took-over") {
        return None;
    }
    let took_over = body.get("tookOver").and_then(Value::as_object)?;
    let workspace = took_over
        .get("workspace")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let Some(workspace) = workspace else {
        return Some(String::new());
    };
    if let Some(goal) = took_over
        .get("goal")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        Some(goal.to_owned())
    } else {
        Some(format!("Took over {workspace}"))
    }
}

pub fn latest_structured_prompt(items: &[Value]) -> String {
    let found = items.iter().rev().find(|item| {
        let body = &item["body"];
        body["kind"].as_str() == Some("message")
            && body["role"].as_str() == Some("user")
            && is_root_item(item)
            && !is_command_entry(body)
    });
    let Some(item) = found else {
        return String::new();
    };
    let body = &item["body"];
    if body["origin"].as_str() == Some("bot-created") {
        return BOT_CREATED_STATUS_LABEL.to_owned();
    }
    if let Some(prompt) = took_over_prompt(body) {
        return prompt;
    }
    let blocks = connector_message_shown_blocks(body);
    blocks
        .iter()
        .filter_map(|b| {
            if b["type"].as_str() == Some("text") {
                b["text"].as_str()
            } else {
                None
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn is_horizontal_space(c: char) -> bool {
    c != '\n' && c != '\r' && is_js_space(c)
}

/// `\[Image #\d+\]` at `at`: the number text and the index after the closing bracket.
fn image_marker_at(text: &str, at: usize) -> Option<(&str, usize)> {
    let rest = text[at..].strip_prefix("[Image #")?;
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 || rest.as_bytes().get(digits) != Some(&b']') {
        return None;
    }
    Some((&rest[..digits], at + "[Image #".len() + digits + 1))
}

/// `[ \t]*`-indented `\r?\n[ \t]*\r?\n` somewhere in `s`.
fn has_blank_line_break(s: &str) -> bool {
    s.match_indices('\n').any(|(i, _)| {
        let rest = s[i + 1..].trim_start_matches([' ', '\t']);
        rest.strip_prefix('\r').unwrap_or(rest).starts_with('\n')
    })
}

/// Backtick runs as (start, length, paragraph); a blank line starts a new paragraph.
fn backtick_runs(text: &str) -> Vec<(usize, usize, usize)> {
    let bytes = text.as_bytes();
    let mut runs = Vec::new();
    let mut paragraph = 0;
    let mut prev_end = 0;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'`' {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && bytes[i] == b'`' {
            i += 1;
        }
        if prev_end > 0 && has_blank_line_break(&text[prev_end..start]) {
            paragraph += 1;
        }
        prev_end = i;
        runs.push((start, i - start, paragraph));
    }
    runs
}

/// Backtick runs grouped by length, with a cursor per length so openers are matched in amortized constant time.
struct BacktickIndex {
    buckets: HashMap<usize, BacktickBucket>,
    paragraph_by_start: HashMap<usize, usize>,
}

#[derive(Default)]
struct BacktickBucket {
    starts: Vec<usize>,
    paragraphs: Vec<usize>,
    cursor: usize,
}

impl BacktickIndex {
    fn new(text: &str) -> Self {
        let mut index = Self {
            buckets: HashMap::new(),
            paragraph_by_start: HashMap::new(),
        };
        for (start, len, paragraph) in backtick_runs(text) {
            index.paragraph_by_start.insert(start, paragraph);
            let bucket = index.buckets.entry(len).or_default();
            bucket.starts.push(start);
            bucket.paragraphs.push(paragraph);
        }
        index
    }

    /// The end of the next run of `len` backticks in the opener's paragraph. Openers must arrive in increasing order.
    fn closing_run_end(&mut self, open_start: usize, len: usize) -> Option<usize> {
        let open_paragraph = *self.paragraph_by_start.get(&open_start)?;
        let bucket = self.buckets.get_mut(&len)?;
        while bucket.cursor < bucket.starts.len() && bucket.starts[bucket.cursor] <= open_start {
            bucket.cursor += 1;
        }
        let start = *bucket.starts.get(bucket.cursor)?;
        (bucket.paragraphs[bucket.cursor] == open_paragraph).then_some(start + len)
    }
}

/// `@"(?:\\"|[^"])*"|@'[^']*'` at `at`: the index after the match.
fn quoted_reference_end(text: &str, at: usize) -> Option<usize> {
    let rest = &text[at..];
    if let Some(body) = rest.strip_prefix("@\"") {
        let bytes = body.as_bytes();
        let mut escaped_quote = None;
        let mut i = 0;
        while i < bytes.len() {
            match bytes[i] {
                b'\\' if bytes.get(i + 1) == Some(&b'"') => {
                    escaped_quote = Some(i + 1);
                    i += 2;
                }
                b'"' => return Some(at + 2 + i + 1),
                _ => i += 1,
            }
        }
        // Backtracking treats the last escaped quote as the closing one.
        return escaped_quote.map(|quote| at + 2 + quote + 1);
    }
    let body = rest.strip_prefix("@'")?;
    body.find('\'').map(|quote| at + 2 + quote + 1)
}

/// Replace `[Image #N]` markers outside code spans and quoted file references.
fn replace_markers_outside_inline_code(
    text: &str,
    replace: &dyn Fn(u64, &str) -> String,
) -> String {
    let bytes = text.as_bytes();
    let mut backticks = BacktickIndex::new(text);
    let mut out = String::new();
    let mut last = 0;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'`' => {
                let len = bytes[i..].iter().take_while(|&&b| b == b'`').count();
                i = backticks.closing_run_end(i, len).unwrap_or(i + len);
            }
            b'@' => {
                i = quoted_reference_end(text, i).unwrap_or(i + 1);
            }
            b'[' => match image_marker_at(text, i) {
                Some((number, end)) => {
                    let number = number.parse::<u64>().unwrap_or(u64::MAX);
                    out.push_str(&text[last..i]);
                    out.push_str(&replace(number, &text[i..end]));
                    last = end;
                    i = end;
                }
                None => i += 1,
            },
            _ => i += 1,
        }
    }
    out.push_str(&text[last..]);
    out
}

/// The opening fence run of a line: up to three spaces, then three or more backticks or tildes.
fn fence_open(bare: &str) -> Option<&str> {
    let (rest, run) = fence_run(bare)?;
    let backtick_info = run.starts_with('`') && rest[run.len()..].contains('`');
    (run.len() >= 3 && !backtick_info).then_some(run)
}

/// A closing fence line: up to three spaces, a run of fence characters, then only spaces and tabs.
fn fence_close(bare: &str) -> Option<&str> {
    let (rest, run) = fence_run(bare)?;
    (run.len() >= 3 && rest[run.len()..].trim_start_matches([' ', '\t']).is_empty()).then_some(run)
}

/// The text after the indent and the fence-character run that starts it.
fn fence_run(bare: &str) -> Option<(&str, &str)> {
    let indent = bare.bytes().take_while(|&b| b == b' ').count();
    if indent > 3 {
        return None;
    }
    let rest = &bare[indent..];
    let fence = rest.chars().next().filter(|c| *c == '`' || *c == '~')?;
    let run = rest.len() - rest.trim_start_matches(fence).len();
    Some((rest, &rest[..run]))
}

fn replace_sent_image_prompt_markers(text: &str, replace: &dyn Fn(u64, &str) -> String) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut prose: Vec<&str> = Vec::new();
    let mut fence: Option<&str> = None;
    let flush = |prose: &mut Vec<&str>, out: &mut Vec<String>| {
        if !prose.is_empty() {
            out.push(replace_markers_outside_inline_code(
                &prose.join("\n"),
                replace,
            ));
            prose.clear();
        }
    };
    for line in text.split('\n') {
        let bare = line.strip_suffix('\r').unwrap_or(line);
        if let Some(open) = fence {
            out.push(line.to_owned());
            if let Some(closer) = fence_close(bare) {
                if closer.as_bytes()[0] == open.as_bytes()[0] && closer.len() >= open.len() {
                    fence = None;
                }
            }
            continue;
        }
        if let Some(opener) = fence_open(bare) {
            flush(&mut prose, &mut out);
            fence = Some(opener);
            out.push(line.to_owned());
            continue;
        }
        prose.push(line);
    }
    flush(&mut prose, &mut out);
    out.join("\n")
}

/// Remove only markers belonging to this send's `image_count`; leave other numbers literal.
pub fn strip_sent_image_prompt_markers(text: &str, image_count: usize) -> String {
    if image_count == 0 || !text.contains("[Image #") {
        return text.to_owned();
    }
    let stripped = replace_sent_image_prompt_markers(text, &|number, marker| {
        if (1..=image_count as u64).contains(&number) {
            String::new()
        } else {
            marker.to_owned()
        }
    });
    without_stripped_marker_space(text, stripped)
}

/// Drop the horizontal space a removed marker leaves at the line's start or end.
fn without_stripped_marker_space(text: &str, stripped: String) -> String {
    if stripped == text {
        return stripped;
    }
    let mut result = if image_marker_at(text.trim_start_matches(is_horizontal_space), 0).is_some() {
        stripped.trim_start_matches(is_horizontal_space).to_owned()
    } else {
        stripped
    };
    let trimmed = text.trim_end_matches(is_horizontal_space);
    if let Some(open) = trimmed.rfind("[Image #") {
        if image_marker_at(trimmed, open).is_some_and(|(_, end)| end == trimmed.len()) {
            result = result.trim_end_matches(is_horizontal_space).to_owned();
        }
    }
    result
}

pub fn split_bot_mentions_text(text: &str) -> String {
    if !text.contains("[Bot: ") {
        return text.to_owned();
    }
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    while let Some(rel) = text[pos..].find("[Bot: ") {
        let start = pos + rel;
        let mut i = start + "[Bot: ".len();
        let mut name = String::new();
        let mut closed_name = false;
        while i < bytes.len() {
            let b = bytes[i];
            if b == b'\\' && i + 1 < bytes.len() && matches!(bytes[i + 1], b'\\' | b'[' | b']') {
                name.push(char::from(bytes[i + 1]));
                i += 2;
            } else if b == b'[' || b == b'\n' {
                break;
            } else if b == b']' {
                closed_name = true;
                i += 1;
                break;
            } else {
                let ch = text[i..].chars().next().unwrap();
                name.push(ch);
                i += ch.len_utf8();
            }
        }
        if !closed_name || name.is_empty() || i >= bytes.len() || bytes[i] != b'(' {
            out.push_str(&text[pos..start + 1]);
            pos = start + 1;
            continue;
        }
        let target_start = i + 1;
        let is_word = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'-';
        let matched_end = if text[target_start..].starts_with("bot:") {
            let mut j = target_start + "bot:".len();
            let id_start = j;
            while j < bytes.len() && is_word(bytes[j]) {
                j += 1;
            }
            if j > id_start {
                if j < bytes.len() && bytes[j] == b'@' {
                    j += 1;
                    if text[j..].starts_with("client:") {
                        j += "client:".len();
                    }
                    let srv_start = j;
                    while j < bytes.len() && is_word(bytes[j]) {
                        j += 1;
                    }
                    if j > srv_start && j < bytes.len() && bytes[j] == b')' {
                        Some(j + 1)
                    } else {
                        None
                    }
                } else if j < bytes.len() && bytes[j] == b')' {
                    Some(j + 1)
                } else {
                    None
                }
            } else {
                None
            }
        } else if text[target_start..].starts_with("bot-chat:") {
            let mut j = target_start + "bot-chat:".len();
            let id_start = j;
            while j < bytes.len() && is_word(bytes[j]) {
                j += 1;
            }
            if j > id_start && j < bytes.len() && bytes[j] == b'/' {
                j += 1;
                let chat_start = j;
                while j < bytes.len() && is_word(bytes[j]) {
                    j += 1;
                }
                if j > chat_start && j < bytes.len() && bytes[j] == b')' {
                    Some(j + 1)
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };
        if let Some(end) = matched_end {
            out.push_str(&text[pos..start]);
            out.push('@');
            out.push_str(&name);
            pos = end;
        } else {
            out.push_str(&text[pos..start + 1]);
            pos = start + 1;
        }
    }
    out.push_str(&text[pos..]);
    out
}

/// Node's `/[\p{L}\p{N}]/u`; `char::is_alphanumeric` also accepts combining marks.
fn has_letter_or_number(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(
            get_general_category(c),
            GeneralCategory::UppercaseLetter
                | GeneralCategory::LowercaseLetter
                | GeneralCategory::TitlecaseLetter
                | GeneralCategory::ModifierLetter
                | GeneralCategory::OtherLetter
                | GeneralCategory::LetterNumber
                | GeneralCategory::DecimalNumber
                | GeneralCategory::OtherNumber
        )
    })
}

pub fn first_structured_prompt(items: &[Value]) -> String {
    const LIMIT: usize = 4000;
    for item in items {
        let body = &item["body"];
        if body["kind"].as_str() != Some("message")
            || body["role"].as_str() != Some("user")
            || !is_root_item(item)
            || is_command_entry(body)
        {
            continue;
        }
        if let Some(origin) = body.get("origin").and_then(Value::as_str) {
            if origin != "connector" {
                continue;
            }
        }
        let blocks = connector_message_shown_blocks(body);
        let image_count = blocks
            .iter()
            .filter(|b| b["type"].as_str() == Some("image-ref"))
            .count();
        let mut prompt = String::new();
        for block in &blocks {
            if block["type"].as_str() == Some("text") {
                if !prompt.is_empty() {
                    prompt.push('\n');
                }
                let stripped = strip_sent_image_prompt_markers(
                    block["text"].as_str().unwrap_or(""),
                    image_count,
                );
                let expanded = split_bot_mentions_text(&stripped);
                let cur_units: usize = prompt.encode_utf16().count();
                prompt.push_str(&slice_utf16(&expanded, LIMIT.saturating_sub(cur_units)));
                if prompt.encode_utf16().count() >= LIMIT {
                    break;
                }
            }
        }
        if has_letter_or_number(&prompt) {
            return prompt.trim().to_owned();
        }
    }
    String::new()
}

pub fn is_thread_goal_frame(frame: &Value) -> bool {
    frame.get("provider").and_then(Value::as_str) == Some("codex")
        && matches!(
            frame.get("kind").and_then(Value::as_str),
            Some("notification:thread/goal/updated" | "notification:thread/goal/cleared")
        )
}

pub fn is_thread_goal_row(body: &Value) -> bool {
    body.get("kind").and_then(Value::as_str) == Some("status")
        && (body.get("threadGoal").is_some_and(|v| !v.is_null())
            || is_thread_goal_frame(&body["providerFrame"]))
}

pub fn goal_from_row(body: &Value) -> Option<Value> {
    if body["kind"].as_str() != Some("status")
        || body["threadGoal"]["state"].as_str() != Some("set")
    {
        return None;
    }
    let goal = &body["threadGoal"]["goal"];
    let status = goal["status"].as_str()?;
    if matches!(
        status,
        "active" | "paused" | "blocked" | "usageLimited" | "budgetLimited" | "complete"
    ) {
        Some(goal.clone())
    } else {
        None
    }
}

pub fn thread_goal_source(items: &[Value]) -> Value {
    let mut latest: Option<&Value> = None;
    for item in items {
        let body = &item["body"];
        let is_transition =
            is_context_clear(body) || (is_root_item(item) && is_thread_goal_row(body));
        if !is_transition {
            continue;
        }
        let seq = item["sequence"].as_i64().unwrap_or(0);
        if latest.is_none_or(|prev| seq > prev["sequence"].as_i64().unwrap_or(0)) {
            latest = Some(item);
        }
    }
    let Some(item) = latest else {
        return json!({ "goal": Value::Null, "row": Value::Null });
    };
    let goal = goal_from_row(&item["body"]);
    let row = if goal.is_some() && item["body"]["kind"].as_str() == Some("status") {
        item["itemId"]
            .as_str()
            .and_then(crate::journal_item::parse_item_key)
            .map(|id| {
                let id_val = match id {
                    crate::journal_item::ParsedItemKey::Orca { client_message_id } => {
                        json!({ "provider": "orca", "clientMessageId": client_message_id })
                    }
                    crate::journal_item::ParsedItemKey::Claude { session_id, uuid } => {
                        json!({ "provider": "claude", "sessionId": session_id, "uuid": uuid })
                    }
                    crate::journal_item::ParsedItemKey::Codex {
                        thread_id,
                        turn_id,
                        ordinal,
                    } => {
                        json!({ "provider": "codex", "threadId": thread_id, "turnId": turn_id, "ordinal": ordinal })
                    }
                    crate::journal_item::ParsedItemKey::Legacy {
                        agent,
                        session_id,
                        record_id,
                    } => {
                        json!({ "provider": "legacy", "agent": agent, "sessionId": session_id, "recordId": record_id })
                    }
                };
                json!({ "identity": id_val, "text": item["body"]["text"] })
            })
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    json!({ "goal": goal, "row": row })
}

pub fn latest_context_facts(items: &[Value], mut minimum_sequence: i64) -> Value {
    let mut used: Option<(i64, Value)> = None;
    let mut window: Option<(i64, Value)> = None;
    for item in items {
        let seq = item["sequence"].as_i64().unwrap_or(0);
        if is_context_clear(&item["body"]) && seq > minimum_sequence {
            minimum_sequence = seq;
            if used.as_ref().is_some_and(|(s, _)| *s <= minimum_sequence) {
                used = None;
            }
            if window.as_ref().is_some_and(|(s, _)| *s <= minimum_sequence) {
                window = None;
            }
        }
        if seq <= minimum_sequence {
            continue;
        }
        if let Some(turn) = read_turn(&item["body"]) {
            let facts = &turn["contextUsage"];
            if facts.get("used").is_some_and(|v| !v.is_null())
                && used.as_ref().is_none_or(|(s, _)| seq >= *s)
            {
                used = Some((seq, facts["used"].clone()));
            }
            if facts.get("window").is_some_and(|v| !v.is_null())
                && window.as_ref().is_none_or(|(s, _)| seq >= *s)
            {
                window = Some((seq, facts["window"].clone()));
            }
        }
    }
    let mut out = Map::new();
    if let Some((_, u)) = used {
        out.insert("used".to_owned(), u);
    }
    if let Some((_, w)) = window {
        out.insert("window".to_owned(), w);
    }
    Value::Object(out)
}

pub fn classify_dispatch_rejection(submission: &Value) -> (&'static str, Option<&'static str>) {
    let rejection = &submission["rejection"];
    let fact_kind = read_failure_fact(rejection)
        .and_then(|f| f.get("kind").and_then(Value::as_str).map(str::to_owned));
    if rejection.is_object()
        && fact_kind
            .as_deref()
            .is_none_or(|k| !is_submission_rejection_kind(k))
    {
        return ("undelivered", None);
    }
    let reason = submission["reason"].as_str();
    let kind = fact_kind.as_deref().or_else(|| legacy_marker_kind(reason));
    let Some(k) = kind else {
        return ("content", Some("failure"));
    };
    let cat = match k {
        "cancelled" => "withdrawn",
        "hostRestarted"
        | "chatClosed"
        | "notDelivered"
        | "unconfirmed"
        | "providerExited"
        | "pluginInputRequired"
        | "hostStopped" => "undelivered",
        "queueFull" | "writeFailed" | "hostFault" => "transport",
        "providerRejected"
        | "contextFull"
        | "modelNotSelected"
        | "claudeEffortInvalid"
        | "attachmentInvalid"
        | "attachmentUnreadable"
        | "emptyMessage"
        | "commandUnavailable"
        | "commandRefused" => "content",
        _ => "startFailed",
    };
    let verdict = match k {
        "cancelled" | "hostRestarted" | "chatClosed" | "notDelivered" | "unconfirmed" => None,
        _ => Some("failure"),
    };
    (cat, verdict)
}

fn legacy_marker_kind(reason: Option<&str>) -> Option<&'static str> {
    let r = reason?;
    if r == "provider_write_failed" || r.starts_with("provider_write_failed: ") {
        return Some("writeFailed");
    }
    match r {
        "provider_cancelled_before_start" => Some("cancelled"),
        "host_restarted_before_delivery" => Some("hostRestarted"),
        "provider_closed_before_delivery" => Some("chatClosed"),
        "claude structured dispatch queue is full" | "codex structured dispatch queue is full" => {
            Some("queueFull")
        }
        "not_delivered" => Some("notDelivered"),
        _ => None,
    }
}

fn is_agent_session_failure_kind(kind: &str) -> bool {
    matches!(
        kind,
        "providerStartFailed"
            | "savedConversationMissing"
            | "claudeBackgroundSessionOwned"
            | "startFailed"
            | "notSignedIn"
            | "cliMissing"
            | "historyTooLarge"
            | "managedAccountEnvOverride"
            | "accountSwitchInProgress"
            | "managedAccountUnsupported"
            | "launchFolderMissing"
            | "historyInOtherAccount"
            | "claudeAccountFolderMissing"
            | "claudeAccountSetupFailed"
            | "codexSystemHomeMissing"
            | "agentCommandNotRunnable"
            | "runtimeNotInstalled"
            | "autoPermissionUnavailable"
            | "fullAccessAsRoot"
            | "botToolsNeedStatusHooks"
            | "botToolsGatewayOutdated"
            | "launchPreparationFailed"
            | "conversationOpenInTerminal"
            | "conversationOpenElsewhere"
            | "providerExited"
            | "restartFailed"
            | "providerRejected"
            | "providerUnavailable"
            | "providerSafetyStopped"
            | "providerResponseFailed"
            | "contextFull"
            | "pluginInputRequired"
            | "modelUnavailable"
            | "modelNotSelected"
            | "claudeEffortInvalid"
            | "attachmentInvalid"
            | "attachmentUnreadable"
            | "emptyMessage"
            | "commandUnavailable"
            | "queueFull"
            | "writeFailed"
            | "cancelled"
            | "chatClosed"
            | "hostRestarted"
            | "notDelivered"
            | "unconfirmed"
            | "commandRefused"
            | "compactionFailed"
            | "compactionUnconfirmed"
            | "cancelUnconfirmed"
            | "stopRefused"
            | "stopFailed"
            | "backgroundTaskNotStopped"
            | "answerUnconfirmed"
            | "hostFault"
            | "hostStopped"
            | "providerRetrying"
            | "usageLimitReached"
            | "previousExitUnverifiable"
            | "sessionNotRestored"
            | "sessionRestoredWithHistory"
            | "sessionBackendChanged"
    )
}

fn is_submission_rejection_kind(kind: &str) -> bool {
    is_agent_session_failure_kind(kind)
        && !matches!(
            kind,
            "providerUnavailable"
                | "providerSafetyStopped"
                | "providerResponseFailed"
                | "compactionFailed"
                | "compactionUnconfirmed"
                | "cancelUnconfirmed"
                | "stopRefused"
                | "stopFailed"
                | "backgroundTaskNotStopped"
                | "answerUnconfirmed"
                | "providerRetrying"
                | "usageLimitReached"
                | "previousExitUnverifiable"
                | "sessionNotRestored"
                | "sessionRestoredWithHistory"
                | "sessionBackendChanged"
        )
}

pub fn read_failure_fact(value: &Value) -> Option<Value> {
    let obj = value.as_object()?;
    let kind = obj.get("kind").and_then(Value::as_str)?;
    if !is_agent_session_failure_kind(kind) {
        return None;
    }
    let mut out = Map::new();
    out.insert("kind".to_owned(), Value::String(kind.to_owned()));
    if let Some(account) = obj.get("account").and_then(Value::as_str) {
        if matches!(account, "managed" | "system") {
            out.insert("account".to_owned(), Value::String(account.to_owned()));
        }
    }
    if let Some(detail) = obj.get("detail").and_then(Value::as_object) {
        if let (Some(text), Some(aud)) = (
            detail.get("text").and_then(Value::as_str),
            detail.get("audience").and_then(Value::as_str),
        ) {
            if matches!(aud, "person" | "log") {
                let bounded = slice_utf16(text.trim(), 512).trim().to_owned();
                if !bounded.is_empty() {
                    out.insert(
                        "detail".to_owned(),
                        json!({ "text": bounded, "audience": aud }),
                    );
                }
            }
        }
    }
    for key in [
        "refusal",
        "attachment",
        "retry",
        "usageLimit",
        "argumentProblem",
        "requestTimeout",
    ] {
        if let Some(v) = obj.get(key).filter(|v| v.is_object()) {
            out.insert(key.to_owned(), v.clone());
        }
    }
    if obj.get("neverReachedAgent").and_then(Value::as_bool) == Some(true) {
        out.insert("neverReachedAgent".to_owned(), Value::Bool(true));
    }
    if let Some(bs) = obj.get("backgroundStop").and_then(Value::as_str) {
        if matches!(bs, "task" | "all") {
            out.insert("backgroundStop".to_owned(), Value::String(bs.to_owned()));
        }
    }
    if kind == "modelUnavailable" {
        if let Some(upd) = obj.get("agentUpdate").and_then(Value::as_str) {
            if !upd.trim().is_empty() {
                out.insert("agentUpdate".to_owned(), Value::String(upd.to_owned()));
            }
        }
    }
    Some(Value::Object(out))
}

pub fn dispatch_was_withdrawn(submission: Option<&Value>) -> bool {
    let Some(sub) = submission else {
        return false;
    };
    sub["dispatchState"].as_str() == Some("rejected")
        && classify_dispatch_rejection(sub).0 == "withdrawn"
}

pub fn compare_item_ids(a: &str, b: &str) -> std::cmp::Ordering {
    a.cmp(b)
}

pub fn parse_json_str(raw: &str) -> Result<Value, crate::ipc::ReadError> {
    serde_json::from_str(raw).map_err(|e| crate::ipc::ReadError::Message(e.to_string()))
}

pub fn _unused_placeholders(_h: &HashMap<String, String>, _s: &HashSet<String>) {}

#[cfg(test)]
mod tests {
    use super::{is_context_clear, latest_context_facts, strip_sent_image_prompt_markers};
    use serde_json::json;

    #[test]
    fn context_clear_object_resets_usage_before_later_turns() {
        let clear = json!({"kind": "status", "contextClear": {"operationId": "op-1", "afterFence": 3, "clearedAt": 9}});
        assert!(is_context_clear(&clear));
        let items = vec![
            json!({"sequence": 1, "body": {"kind": "turn", "contextUsage": {"used": {"kind": "percentage", "value": 40}}}}),
            json!({"sequence": 2, "body": clear}),
            json!({"sequence": 3, "body": {"kind": "turn", "contextUsage": {"window": {"size": 8}}}}),
        ];
        assert_eq!(
            latest_context_facts(&items, 0),
            json!({"window": {"size": 8}})
        );
    }

    #[test]
    fn partial_clear_object_is_not_a_boundary() {
        assert!(!is_context_clear(
            &json!({"kind": "status", "contextClear": {"operationId": ""}})
        ));
    }

    #[test]
    fn backtick_opener_with_backtick_in_info_string_is_prose() {
        assert_eq!(
            strip_sent_image_prompt_markers("```a`b\nword [Image #1]", 1),
            "```a`b\nword"
        );
    }

    #[test]
    fn closing_backtick_run_must_match_length_and_paragraph() {
        assert_eq!(
            strip_sent_image_prompt_markers("`a` `b`[Image #1]\n\n`c\n\nd` [Image #2]", 2),
            "`a` `b`\n\n`c\n\nd`"
        );
        assert_eq!(
            strip_sent_image_prompt_markers("`a` `b`[Image #1]\n\n`c\n\nd` [Image #2]", 1),
            "`a` `b`\n\n`c\n\nd` [Image #2]"
        );
    }
}
