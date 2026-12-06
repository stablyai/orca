use crate::database_read::{req_i64, req_str};
use crate::ipc::ReadError;
use crate::journal_item::{
    canonical_item_id, hydrate_stored_item_value, hydrate_text_tail, shortened_json_sql,
    submission_key, JOURNAL_READER_REPLY_BYTE_LIMIT,
};
use crate::journal_rules::{
    first_structured_prompt, is_root_item, parse_json_str, read_turn, slice_utf16,
    strip_sent_image_prompt_markers, took_over_prompt,
};
use crate::point_inputs::query_submission_by_id;
use crate::point_items::{context_head, read_source_items_slice, visible_item};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

const JOURNAL_FIND_ROWS_PAGE: usize = 1024;
const JOURNAL_FIND_TEXTS_PAGE: usize = 128;
const FIND_PAGE_SOURCE_BYTES: usize = 8 * 1024 * 1024;
const FIND_PAGE_REPLY_BYTES: usize = JOURNAL_READER_REPLY_BYTE_LIMIT / 4;
const FIND_SINGLE_SOURCE_BYTES: usize = JOURNAL_READER_REPLY_BYTE_LIMIT;
const FIND_SINGLE_REPLY_BYTES: usize = (3 * JOURNAL_READER_REPLY_BYTE_LIMIT) / 4;
const SEARCHABLE_SQL: &str = "hidden=0 AND kind='message' AND root=1 AND subagent_row=0
  AND message_role IN ('user','assistant')
  AND COALESCE(lifecycle_state,'') NOT IN ('running','pending') AND live_work=0";

const WINDOW_BYTES: usize = JOURNAL_READER_REPLY_BYTE_LIMIT / 2;
const CUT_ROW_BYTES: usize = 64 * 1024;
const INDEXED_ONLY_ROW_CAP: i64 = 4096;
const RECENT_ROW_CAP: i64 = 1024;
const RECENT_FAMILY_CAP: usize = 64;
const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;
const FIRST_PROMPT_SCAN_LIMIT: usize = 512;

pub fn read_consumer_or_find(
    conn: &Connection,
    session: &str,
    epoch: &str,
    kind: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    match kind {
        "find-rows" => read_find_rows(conn, session, epoch, op),
        "find-texts" => read_find_texts(conn, session, epoch, op),
        "naming-prompt" => read_naming_prompt(conn, session, epoch, op),
        "automation-run" => read_automation_run(conn, session, epoch, op),
        "bot-memory-sources" => read_bot_memory_sources(conn, session, epoch, op),
        "automation-result-notes" => read_automation_result_notes(conn, session, epoch),
        "operation-window" => read_operation_window(conn, session, epoch, op),
        "turn-attribution" => read_turn_attribution(conn, session, epoch, op),
        "prompt-item" => read_prompt_item(conn, session, epoch, op),
        "latest-task-list" => read_latest_task_list(conn, session, epoch),
        "run-mentions" => read_run_mentions(conn, session, epoch, op),
        "turn-ran-since" => read_turn_ran_since(conn, session, epoch, op),
        "ended-turn-count" => read_ended_turn_count(conn, session, epoch),
        "send-fingerprints" => read_send_fingerprints(conn, session, epoch),
        "operation-sent" => read_operation_sent(conn, session, epoch, op),
        "accepted-send-of-row" => read_accepted_send_of_row(conn, session, epoch, op),
        "first-submitted-prompt" => read_first_submitted_prompt(conn, session, epoch, op),
        _ => Err(ReadError::Unsupported),
    }
}

fn decode_hydrated_item(
    conn: &Connection,
    session: &str,
    epoch: &str,
    raw: &str,
) -> Result<Value, ReadError> {
    let val = parse_json_str(raw)?;
    if val.get("itemId").and_then(Value::as_str).is_some()
        && val.get("body").is_some_and(Value::is_object)
    {
        return Ok(hydrate_stored_item_value(
            conn, session, epoch, val, None, None,
        )?);
    }
    Ok(val)
}

fn has_table(conn: &Connection, name: &str) -> Result<bool, ReadError> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?",
            params![name],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

fn has_index(conn: &Connection, name: &str) -> Result<bool, ReadError> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM sqlite_schema WHERE type='index' AND name=?",
            params![name],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

fn latest_clear_floor(conn: &Connection, session: &str, epoch: &str) -> Result<i64, ReadError> {
    let seq: Option<i64> = conn
        .query_row(
            "SELECT sequence FROM journal_items INDEXED BY journal_items_context_clear
             WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1
             ORDER BY sequence DESC LIMIT 1",
            params![session, epoch],
            |r| r.get(0),
        )
        .optional()?;
    Ok(seq.unwrap_or(0))
}

fn read_find_rows(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let last_seq: i64 = conn
        .query_row(
            "SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?",
            params![session, epoch],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0);
    let revision = json!({ "epoch": epoch, "sequence": last_seq });
    let Some(after) = op.get("after") else {
        return Ok(json!({ "kind": "find-rows", "revision": revision, "rows": [], "done": true }));
    };
    let floor = latest_clear_floor(conn, session, epoch)?;
    let (s0, s1, s2) = match after.as_object() {
        Some(obj) => {
            let seq = obj.get("sequence").and_then(Value::as_i64).unwrap_or(floor);
            if seq >= floor {
                (
                    seq,
                    obj.get("sequenceIndex")
                        .and_then(Value::as_i64)
                        .unwrap_or(0),
                    obj.get("ordinal").and_then(Value::as_i64).unwrap_or(0),
                )
            } else {
                (floor, -1, -1)
            }
        }
        None => (floor, -1, -1),
    };
    let sql = format!(
        "SELECT item_id, sequence, sequence_index, ordinal, revision
         FROM journal_items INDEXED BY journal_items_visible_position
         WHERE session_id=? AND epoch=? AND (sequence, sequence_index, ordinal) > (?, ?, ?)
           AND {SEARCHABLE_SQL}
         ORDER BY sequence, sequence_index, ordinal LIMIT ?"
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut query_rows = stmt.query(params![
        session,
        epoch,
        s0,
        s1,
        s2,
        (JOURNAL_FIND_ROWS_PAGE + 1) as i64
    ])?;
    let mut rows = Vec::new();
    while let Some(r) = query_rows.next()? {
        rows.push(json!({
            "itemId": r.get::<_, String>(0)?,
            "sequence": r.get::<_, i64>(1)?,
            "sequenceIndex": r.get::<_, i64>(2)?,
            "ordinal": r.get::<_, i64>(3)?,
            "revision": r.get::<_, i64>(4)?,
        }));
    }
    let done = rows.len() <= JOURNAL_FIND_ROWS_PAGE;
    rows.truncate(JOURNAL_FIND_ROWS_PAGE);
    Ok(json!({
        "kind": "find-rows",
        "revision": revision,
        "rows": rows,
        "done": done,
    }))
}

fn read_find_texts(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let item_ids = op["itemIds"]
        .as_array()
        .ok_or_else(|| ReadError::Message("itemIds must be an array".to_owned()))?;
    let folded_query = op["foldedQuery"].as_str().unwrap_or("");
    let tail_table = has_table(conn, "journal_text_tail")?;
    let tail_bytes = if tail_table {
        "+ COALESCE((SELECT SUM(octet_length(text)) FROM journal_text_tail AS tail
          WHERE tail.session_id=item.session_id AND tail.epoch=item.epoch
          AND tail.item_id=item.item_id), 0)"
    } else {
        ""
    };
    let size_sql = format!(
        "SELECT revision, octet_length(payload_json) {tail_bytes} AS bytes
         FROM journal_items AS item WHERE session_id=? AND epoch=? AND item_id=? AND {SEARCHABLE_SQL}"
    );
    let mut size_stmt = conn.prepare_cached(&size_sql)?;
    let mut payload_stmt = conn.prepare_cached(
        "SELECT payload_json FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?",
    )?;

    let mut texts = Vec::new();
    let mut consumed = 0usize;
    let mut source_bytes = 0usize;
    let mut reply_bytes = 2 * epoch.encode_utf16().count() + 256;

    for id_val in item_ids.iter().take(JOURNAL_FIND_TEXTS_PAGE) {
        let Some(item_id) = id_val.as_str() else {
            consumed += 1;
            continue;
        };
        let header: Option<(i64, i64)> = size_stmt
            .query_row(params![session, epoch, item_id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?;
        let Some((revision, bytes_i64)) = header else {
            consumed += 1;
            continue;
        };
        let bytes = bytes_i64.max(0) as usize;
        let entry_bytes = 2 * item_id.encode_utf16().count() + 128;
        let large = bytes > FIND_PAGE_SOURCE_BYTES;
        let reply_limit = if texts.is_empty() {
            FIND_SINGLE_REPLY_BYTES
        } else {
            FIND_PAGE_REPLY_BYTES
        };
        if !texts.is_empty() && (large || reply_bytes + entry_bytes + 2 * bytes > reply_limit) {
            break;
        }
        if reply_bytes + entry_bytes > reply_limit {
            if consumed == 0 {
                return Err(ReadError::Message(
                    "Journal Find row identity exceeds the page budget".to_owned(),
                ));
            }
            break;
        }
        if source_bytes > 0 && source_bytes + bytes > FIND_PAGE_SOURCE_BYTES {
            break;
        }
        let folded_opt = if bytes <= FIND_SINGLE_SOURCE_BYTES {
            let raw: Option<String> = payload_stmt
                .query_row(params![session, epoch, item_id], |r| r.get(0))
                .optional()?;
            match raw {
                Some(r) => Some(fold_find_text(conn, session, epoch, &r)?),
                None => Some(String::new()),
            }
        } else {
            None
        };
        source_bytes += bytes;
        reply_bytes += entry_bytes;
        if let Some(ref text) = folded_opt {
            let text_bytes = 2 * text.encode_utf16().count();
            if reply_bytes + text_bytes <= reply_limit {
                texts.push(json!({ "itemId": item_id, "revision": revision, "text": text }));
                reply_bytes += text_bytes;
            } else {
                let count = scan_find_matches(text, folded_query);
                texts.push(json!({ "itemId": item_id, "revision": revision, "count": count }));
            }
        } else {
            texts.push(json!({ "itemId": item_id, "revision": revision, "count": Value::Null }));
        }
        consumed += 1;
        if large || reply_bytes > FIND_PAGE_REPLY_BYTES {
            break;
        }
    }

    Ok(json!({
        "kind": "find-texts",
        "epoch": epoch,
        "consumed": consumed,
        "texts": texts,
    }))
}

fn scan_find_matches(folded_text: &str, folded_query: &str) -> usize {
    if folded_query.is_empty() {
        return 0;
    }
    let mut count = 0usize;
    let mut offset = 0usize;
    while let Some(pos) = folded_text[offset..].find(folded_query) {
        count += 1;
        offset += pos + folded_query.len();
    }
    count
}

fn fold_find_text(
    conn: &Connection,
    session: &str,
    epoch: &str,
    payload: &str,
) -> Result<String, ReadError> {
    let parsed = parse_json_str(payload)?;
    let hydrated = hydrate_text_tail(conn, session, epoch, parsed)?;
    let Some(source) = extract_find_source(&hydrated) else {
        return Ok(String::new());
    };
    let extracted = extract_markdown_find_text(&source);
    Ok(extracted.to_lowercase())
}

fn extract_find_source(item: &Value) -> Option<String> {
    let body = item.get("body")?;
    if body.get("kind").and_then(Value::as_str) != Some("message") {
        return None;
    }
    let role = body.get("role").and_then(Value::as_str)?;
    if role != "user" && role != "assistant" {
        return None;
    }
    if body["command"]["idle"].as_bool() == Some(true)
        || (role == "user"
            && (body["orcaNotice"].as_str() == Some("card-answer")
                || (body["origin"].as_str() == Some("automation-run")
                    && body["automationRun"]["runId"].is_string())))
        || body.get("toolAdded").is_some_and(|v| !v.is_null())
    {
        return None;
    }
    // Check noise on user messages with plain text
    let mut blocks = if let Some(tp) = took_over_prompt(body) {
        vec![json!({ "type": "text", "text": tp })]
    } else if let Some(arr) = body.get("blocks").and_then(Value::as_array) {
        arr.clone()
    } else {
        let t = body.get("text").and_then(Value::as_str)?;
        vec![json!({ "type": "text", "text": t })]
    };
    blocks.retain(|b| !is_wordless_or_turn_start(b));
    let mut has_tool = false;
    let mut prose = Vec::new();
    for b in &blocks {
        match b.get("type").and_then(Value::as_str) {
            Some("tool-call" | "tool-result") => has_tool = true,
            Some("subagent-group" | "background-task") => {}
            Some("text") => prose.push(b.clone()),
            _ => {}
        }
    }
    if role == "user" && !has_tool {
        let joined: String = prose
            .iter()
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("")
            .trim()
            .to_owned();
        if is_harness_injected_text(&joined) {
            return None;
        }
    }
    let shortened = item.get("shortened").and_then(Value::as_bool) == Some(true);
    let display = if let Some(from) = body.get("from").filter(|v| v.is_object()) {
        extract_orchestration_display(&blocks, from, shortened)
    } else {
        None
    };
    let text = if let Some(d) = display {
        d
    } else {
        let mut parts = Vec::new();
        for b in &prose {
            if let Some(t) = b.get("text").and_then(Value::as_str) {
                if !t.is_empty() {
                    parts.push(t);
                }
            }
        }
        let joined = parts.join("\n\n");
        let cleaned = strip_sent_image_prompt_markers(&joined, 0);
        if role == "user" {
            cleaned
        } else {
            strip_visual_directive_lines(&cleaned)
        }
    };
    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

fn is_wordless_or_turn_start(block: &Value) -> bool {
    let t = block.get("type").and_then(Value::as_str);
    if t == Some("provider-turn-start") {
        return true;
    }
    if t == Some("text") && block.get("providerFrame").is_some_and(|v| !v.is_null()) {
        return block
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .is_empty();
    }
    false
}

fn is_harness_injected_text(text: &str) -> bool {
    let head: String = text.trim_start().chars().take(256).collect();
    let lower = head.to_ascii_lowercase();
    for prefix in [
        "<channel source=",
        "[request interrupted",
        "a message arrived from ",
        "another claude session sent a message",
        "no response requested.",
        "caveat: the messages below were generated by the user while running local commands",
        "this session is being continued from a previous conversation",
    ] {
        if lower.starts_with(prefix) {
            return true;
        }
    }
    if let Some(rest) = lower.strip_prefix('<') {
        let tag: String = rest
            .chars()
            .take_while(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '-')
            .collect();
        if matches!(
            tag.as_str(),
            "agent-message"
                | "bash-input"
                | "bash-stderr"
                | "bash-stdout"
                | "command-args"
                | "command-message"
                | "command-name"
                | "cross-session-message"
                | "fork-boilerplate"
                | "local-command-caveat"
                | "local-command-stderr"
                | "local-command-stdout"
                | "mcp-polling-update"
                | "mcp-resource-update"
                | "system-reminder"
                | "task-notification"
                | "teammate-message"
                | "user-memory-input"
                | "user-prompt-submit-hook"
        ) {
            return true;
        }
    }
    false
}

fn extract_orchestration_display(
    blocks: &[Value],
    from: &Value,
    _shortened: bool,
) -> Option<String> {
    let msg_kind = from["orchestration"]["message"].as_str()?;
    if msg_kind != "task" {
        return None;
    }
    let texts: Vec<&str> = blocks
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
        .filter_map(|b| b.get("text").and_then(Value::as_str))
        .collect();
    if texts.len() != 1 {
        return None;
    }
    let text = texts[0];
    let marker = "\n---\n";
    text.find(marker)
        .map(|i| text[i + marker.len()..].to_owned())
}

fn strip_visual_directive_lines(text: &str) -> String {
    if !text.contains("::orca-visual{") && !text.contains("::orca-webhook{") {
        return text.to_owned();
    }
    let mut kept = Vec::new();
    let mut in_fence = false;
    for line in text.split('\n') {
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
        }
        if !in_fence
            && (trimmed.starts_with("::orca-visual{") || trimmed.starts_with("::orca-webhook{"))
        {
            continue;
        }
        kept.push(line);
    }
    kept.join("\n").trim().to_owned()
}

fn extract_markdown_find_text(md: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut fence: Option<(char, usize, bool)> = None;
    let mut code_buf = String::new();
    for raw_line in md.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if let Some((fch, flen, is_math)) = fence {
            let t = line.trim_start();
            let count = t.chars().take_while(|&c| c == fch).count();
            if count >= flen && t[count * fch.len_utf8()..].trim().is_empty() {
                if !is_math {
                    out.push(std::mem::take(&mut code_buf));
                } else {
                    code_buf.clear();
                }
                fence = None;
                continue;
            }
            if !is_math {
                code_buf.push_str(line);
                code_buf.push('\n');
            }
            continue;
        }
        let t = line.trim_start();
        if t.starts_with("```") || t.starts_with("~~~") {
            let fch = t.chars().next().unwrap_or('`');
            let count = t.chars().take_while(|&c| c == fch).count();
            let info = t[count * fch.len_utf8()..].trim();
            if !(fch == '`' && info.contains('`')) {
                let is_math = info.eq_ignore_ascii_case("math");
                fence = Some((fch, count, is_math));
                code_buf.clear();
                continue;
            }
        }
        if t.starts_with("$$") && t.len() > 2 && t[2..].trim().is_empty() {
            fence = Some(('$', 2, true));
            continue;
        }
        let mut stripped = line.trim_start_matches([' ', '>']);
        if let Some(after_hash) = stripped.strip_prefix('#') {
            let more = after_hash.trim_start_matches('#');
            if more.starts_with(' ') || more.is_empty() {
                stripped = more.trim_start();
            }
        } else if let Some(rest) = strip_list_marker(stripped) {
            stripped = rest;
        }
        if stripped.is_empty()
            || (stripped.len() >= 3
                && (stripped.bytes().all(|b| b == b'-' || b == b' ')
                    || stripped.bytes().all(|b| b == b'*' || b == b' ')
                    || stripped.bytes().all(|b| b == b'_' || b == b' ')))
        {
            continue;
        }
        collect_inline_find_segments(stripped, &mut out);
    }
    if let Some((_, _, is_math)) = fence {
        if !is_math && !code_buf.is_empty() {
            out.push(code_buf);
        }
    }
    out.join("\0")
}

fn strip_list_marker(line: &str) -> Option<&str> {
    if let Some(rest) = line
        .strip_prefix("- ")
        .or_else(|| line.strip_prefix("* "))
        .or_else(|| line.strip_prefix("+ "))
    {
        if let Some(task) = rest
            .strip_prefix("[ ] ")
            .or_else(|| rest.strip_prefix("[x] "))
            .or_else(|| rest.strip_prefix("[X] "))
        {
            return Some(task);
        }
        return Some(rest);
    }
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    if digits > 0 && digits <= 9 {
        let after = &line[digits..];
        if let Some(rest) = after
            .strip_prefix(". ")
            .or_else(|| after.strip_prefix(") "))
        {
            return Some(rest);
        }
    }
    None
}

fn collect_inline_find_segments(s: &str, out: &mut Vec<String>) {
    let bytes = s.as_bytes();
    let mut i = 0usize;
    let mut cur = String::new();
    let flush = |cur: &mut String, out: &mut Vec<String>| {
        if !cur.trim().is_empty() {
            out.push(std::mem::take(cur));
        } else {
            cur.clear();
        }
    };
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            let next = s[i + 1..].chars().next().unwrap();
            if next.is_ascii_punctuation() {
                cur.push(next);
                i += 1 + next.len_utf8();
                continue;
            }
        }
        if bytes[i] == b'`' {
            let ticks = bytes[i..].iter().take_while(|&&b| b == b'`').count();
            let start = i + ticks;
            if let Some(end_rel) = find_closing_ticks(&s[start..], ticks) {
                flush(&mut cur, out);
                let code = s[start..start + end_rel].trim().to_owned();
                out.push(code);
                i = start + end_rel + ticks;
                continue;
            }
        }
        if bytes[i] == b'$' {
            let dbl = i + 1 < bytes.len() && bytes[i + 1] == b'$';
            let opener = if dbl { 2 } else { 1 };
            if let Some(end_rel) = s[i + opener..].find(if dbl { "$$" } else { "$" }) {
                let inner = &s[i + opener..i + opener + end_rel];
                if dbl || (!inner.is_empty() && !inner.starts_with(' ') && !inner.ends_with(' ')) {
                    flush(&mut cur, out);
                    i = i + opener + end_rel + opener;
                    continue;
                }
            }
        }
        if bytes[i] == b'!' && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            if let Some(close_br) = s[i + 2..].find(']') {
                let after = i + 2 + close_br + 1;
                if after < bytes.len() && bytes[after] == b'(' {
                    if let Some(close_p) = s[after + 1..].find(')') {
                        i = after + 1 + close_p + 1;
                        continue;
                    }
                }
            }
        }
        if bytes[i] == b'[' {
            if let Some(close_br) = s[i + 1..].find(']') {
                let label = &s[i + 1..i + 1 + close_br];
                let after = i + 1 + close_br + 1;
                if after < bytes.len() && bytes[after] == b'(' {
                    if let Some(close_p) = s[after + 1..].find(')') {
                        flush(&mut cur, out);
                        collect_inline_find_segments(label, out);
                        i = after + 1 + close_p + 1;
                        continue;
                    }
                }
            }
        }
        let mut matched_delim = false;
        for delim in ["***", "___", "**", "__", "~~", "*", "_"] {
            if s[i..].starts_with(delim) {
                let rest = &s[i + delim.len()..];
                if let Some(end_rel) = rest.find(delim) {
                    if end_rel > 0 {
                        flush(&mut cur, out);
                        collect_inline_find_segments(&rest[..end_rel], out);
                        i = i + delim.len() + end_rel + delim.len();
                        matched_delim = true;
                        break;
                    }
                }
            }
        }
        if matched_delim {
            continue;
        }
        if i < bytes.len() {
            let ch = s[i..].chars().next().unwrap();
            cur.push(ch);
            i += ch.len_utf8();
        }
    }
    flush(&mut cur, out);
}

fn find_closing_ticks(s: &str, count: usize) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let run = bytes[i..].iter().take_while(|&&b| b == b'`').count();
            if run == count {
                return Some(i);
            }
            i += run;
        } else {
            i += 1;
        }
    }
    None
}

fn read_naming_prompt(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let floor = latest_clear_floor(conn, session, epoch)?;
    let host_started_at = op.get("hostStartedAt").and_then(Value::as_f64);
    let mut after = (floor, -1i64, -1i64);
    let limit = if host_started_at.is_some() { 2 } else { 128 };
    let mut stmt = conn.prepare_cached(
        "SELECT payload_json, sequence, sequence_index, ordinal FROM journal_items
         INDEXED BY journal_items_root_position
         WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
           AND kind='message' AND message_role='user' AND command_entry=0 AND sequence>?
           AND (sequence, sequence_index, ordinal) > (?, ?, ?)
         ORDER BY sequence, sequence_index, ordinal LIMIT ?",
    )?;
    loop {
        let mut rows = stmt.query(params![
            session,
            epoch,
            floor,
            after.0,
            after.1,
            after.2,
            limit as i64
        ])?;
        let mut items = Vec::new();
        let mut count = 0usize;
        while let Some(r) = rows.next()? {
            let pj = r.get::<_, String>(0)?;
            let seq = r.get::<_, i64>(1)?;
            let si = r.get::<_, i64>(2)?;
            let ord = r.get::<_, i64>(3)?;
            after = (seq, si, ord);
            count += 1;
            items.push(decode_hydrated_item(conn, session, epoch, &pj)?);
        }
        if let Some(started_at) = host_started_at {
            if items.len() != 1 {
                return Ok(json!({ "kind": "naming-prompt", "prompt": "" }));
            }
            let first = &items[0];
            let first_id = first["itemId"].as_str().unwrap_or("");
            let alias: Option<String> = conn
                .query_row(
                    "SELECT item_id FROM journal_item_aliases
                     WHERE session_id=? AND epoch=? AND provider_item_id=?",
                    params![session, epoch, first_id],
                    |r| r.get(0),
                )
                .optional()?;
            let lookup_id = alias.as_deref().unwrap_or(first_id);
            let sub_raw: Option<String> = conn
                .query_row(
                    "SELECT payload_json FROM journal_submission_attempts
                     WHERE session_id=? AND epoch=? AND item_id=? AND current=1",
                    params![session, epoch, lookup_id],
                    |r| r.get(0),
                )
                .optional()?;
            let send = match sub_raw {
                Some(raw) => {
                    let s = parse_json_str(&raw)?;
                    let matches_first = s["providerItemId"].as_str() == Some(first_id)
                        || s["clientMessageId"]
                            .as_str()
                            .is_some_and(|cid| submission_key(cid) == first_id);
                    if matches_first
                        && (floor == 0 || s["acceptedSequence"].as_i64().unwrap_or(0) > floor)
                    {
                        Some(s)
                    } else {
                        None
                    }
                }
                None => None,
            };
            let Some(sub) = send else {
                return Ok(json!({ "kind": "naming-prompt", "prompt": "" }));
            };
            let submitted_at = sub["submittedAt"].as_f64().unwrap_or(0.0);
            let recovered = sub["recovered"].as_bool() == Some(true);
            let ds = sub["dispatchState"].as_str().unwrap_or("");
            if submitted_at < started_at || recovered || !matches!(ds, "accepted" | "pending") {
                return Ok(json!({ "kind": "naming-prompt", "prompt": "" }));
            }
            let prompt = first_structured_prompt(&items);
            return Ok(json!({ "kind": "naming-prompt", "prompt": prompt }));
        }
        let prompt = first_structured_prompt(&items);
        if !prompt.is_empty() || count < 128 {
            return Ok(json!({ "kind": "naming-prompt", "prompt": prompt }));
        }
    }
}

fn read_automation_run(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let message_id = req_str(op, "messageId")?;
    let input_ids = op["inputIds"]
        .as_array()
        .ok_or_else(|| ReadError::Message("inputIds must be an array".to_owned()))?;
    let floor = latest_clear_floor(conn, session, epoch)?;
    let consumed_as: Option<String> = conn
        .query_row(
            "SELECT (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.consumedAs') END)
             FROM journal_queue_cards WHERE session_id=? AND epoch=? AND message_id=?",
            params![session, epoch, message_id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    let mut ids = Vec::new();
    let mut seen_ids = HashSet::new();
    for v in input_ids {
        if let Some(s) = v.as_str() {
            if seen_ids.insert(s.to_owned()) {
                ids.push(s.to_owned());
            }
        }
    }
    if seen_ids.insert(message_id.to_owned()) {
        ids.push(message_id.to_owned());
    }
    if let Some(ca) = consumed_as {
        if seen_ids.insert(ca.clone()) {
            ids.push(ca);
        }
    }
    let mut submissions = Vec::new();
    for id in ids {
        if let Some(send) = query_submission_by_id(conn, session, epoch, &id)? {
            if floor == 0 || send["acceptedSequence"].as_i64().unwrap_or(0) > floor {
                submissions.push(send);
            }
        }
    }

    let mut opener_stmt = conn.prepare_cached(
        "SELECT payload_json, sequence, sequence_index, ordinal FROM journal_items
         INDEXED BY journal_items_opener
         WHERE session_id=? AND epoch=? AND hidden=0 AND opener_item_id=?
           AND root=1 AND turn_id IS NOT NULL AND sequence>?
         ORDER BY sequence, sequence_index, ordinal LIMIT 1",
    )?;
    let mut turn_stmt = conn.prepare_cached(
        "SELECT payload_json, sequence, sequence_index, ordinal FROM journal_items
         WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0
           AND root=1 AND turn_id IS NOT NULL AND sequence>?",
    )?;
    let mut turn_msgs_stmt = conn.prepare_cached(
        "SELECT ordinal, payload_json FROM journal_items INDEXED BY journal_items_stop_turn
         WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=? AND ordinal>?
           AND root=1 AND kind='message' AND message_role='assistant' AND turn_scope_kind='turn' AND sequence>?
         ORDER BY ordinal LIMIT 128",
    )?;

    let mut items_map: HashMap<String, (i64, i64, i64, Value)> = HashMap::new();
    for send in &submissions {
        let mut keys = Vec::new();
        if let Some(cid) = send["clientMessageId"].as_str() {
            keys.push(submission_key(cid));
        }
        if let Some(pid) = send["providerItemId"].as_str() {
            keys.push(pid.to_owned());
        }
        let mut cands: Vec<(i64, i64, i64, String)> = Vec::new();
        for key in keys {
            let mut rows = opener_stmt.query(params![session, epoch, key, floor])?;
            while let Some(r) = rows.next()? {
                cands.push((r.get(1)?, r.get(2)?, r.get(3)?, r.get(0)?));
            }
        }
        if send["answeredInTurn"]["via"].as_str() == Some("start") {
            if let Some(tid) = send["answeredInTurn"]["turnItemId"].as_str() {
                let row = turn_stmt
                    .query_row(params![session, epoch, tid, floor], |r| {
                        Ok((r.get(1)?, r.get(2)?, r.get(3)?, r.get(0)?))
                    })
                    .optional()?;
                if let Some(r) = row {
                    cands.push(r);
                }
            }
        }
        cands.sort_by_key(|c| (c.0, c.1, c.2));
        let Some((seq, si, ord, raw)) = cands.into_iter().next() else {
            continue;
        };
        let turn = decode_hydrated_item(conn, session, epoch, &raw)?;
        let turn_id = turn["itemId"].as_str().unwrap_or("").to_owned();
        items_map.insert(turn_id.clone(), (seq, si, ord, turn));

        let mut after_ord = -1i64;
        loop {
            let mut rows =
                turn_msgs_stmt.query(params![session, epoch, turn_id, after_ord, floor])?;
            let mut count = 0usize;
            while let Some(r) = rows.next()? {
                let o = r.get::<_, i64>(0)?;
                let pj = r.get::<_, String>(1)?;
                after_ord = o;
                count += 1;
                let item = decode_hydrated_item(conn, session, epoch, &pj)?;
                let iid = item["itemId"].as_str().unwrap_or("").to_owned();
                let s = item["sequence"].as_i64().unwrap_or(0);
                let sidx = item["sequenceIndex"].as_i64().unwrap_or(0);
                items_map.insert(iid, (s, sidx, o, item));
            }
            if count < 128 {
                break;
            }
        }
    }

    let mut entries: Vec<_> = items_map.into_values().collect();
    entries.sort_by_key(|e| (e.0, e.1, e.2));
    let items: Vec<Value> = entries.into_iter().map(|e| e.3).collect();
    Ok(json!({
        "kind": "automation-run",
        "snapshot": {
            "sessionId": session,
            "cursor": context_head(conn, session, epoch)?,
            "submissions": submissions,
            "items": items,
        }
    }))
}

fn read_bot_memory_sources(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    const LIMIT: usize = 200;
    const URL_LIMIT: usize = 300;
    let after_seq = op.get("after").and_then(Value::as_i64).unwrap_or(-1);
    let mut pos = (after_seq, MAX_SAFE_INT, MAX_SAFE_INT);
    let mut stmt = conn.prepare_cached(
        "SELECT sequence, sequence_index, ordinal, payload_json
         FROM journal_items INDEXED BY journal_items_visible_position
         WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND message_role='user'
           AND (sequence, sequence_index, ordinal) > (?, ?, ?)
         ORDER BY sequence, sequence_index, ordinal LIMIT 256",
    )?;
    let mut places: Vec<(String, Vec<String>, HashSet<String>)> = Vec::new();
    let mut place_idx: HashMap<String, usize> = HashMap::new();
    let mut urls: Vec<String> = Vec::new();
    let mut url_set: HashSet<String> = HashSet::new();

    let is_sep = |c: char| c == '\u{00b7}' || c == '<' || c == '>' || c.is_whitespace();
    let collapse_sep = |s: &str| -> String {
        let mut out = String::with_capacity(s.len());
        let mut prev = false;
        for c in s.chars() {
            if is_sep(c) {
                if !prev {
                    out.push(' ');
                    prev = true;
                }
            } else {
                out.push(c);
                prev = false;
            }
        }
        out
    };
    let shown = |raw: &str| -> String {
        let owned;
        let text = if raw.encode_utf16().count() > LIMIT * 4 {
            owned = collapse_sep(raw);
            owned.as_str()
        } else {
            raw
        };
        let mut kept = 0usize;
        for (idx, c) in text.char_indices() {
            if !is_sep(c) {
                kept += 1;
                if kept > LIMIT {
                    let end = idx + c.len_utf8();
                    return text[..end].to_owned();
                }
            }
        }
        text.to_owned()
    };

    loop {
        let mut rows = stmt.query(params![session, epoch, pos.0, pos.1, pos.2])?;
        let mut count = 0usize;
        while let Some(r) = rows.next()? {
            pos = (r.get(0)?, r.get(1)?, r.get(2)?);
            let pj = r.get::<_, String>(3)?;
            count += 1;
            let item = decode_hydrated_item(conn, session, epoch, &pj)?;
            let body = &item["body"];
            if body.get("kind").and_then(Value::as_str) != Some("message")
                || body.get("role").and_then(Value::as_str) != Some("user")
            {
                continue;
            }
            let src: Option<(String, Option<String>, Option<String>)> =
                if let Some(ms) = body.get("memorySource").and_then(Value::as_str) {
                    if let Some((pl, u)) = parse_memory_source_link(ms) {
                        Some((pl, None, Some(u)))
                    } else {
                        Some((ms.to_owned(), None, None))
                    }
                } else if body.get("origin").and_then(Value::as_str) == Some("connector") {
                    if let Some(asker) = body.get("asker").filter(|v| v.is_object()) {
                        let source = asker["source"].as_str().unwrap_or("");
                        let app = match source {
                            "slack" => "Slack",
                            "telegram" => "Telegram",
                            _ => source,
                        };
                        let place = if source == "slack" {
                            app.to_owned()
                        } else {
                            format!("{app} {}", asker["place"]["id"].as_str().unwrap_or(""))
                        };
                        let person = asker["name"]
                            .as_str()
                            .or_else(|| asker["userId"].as_str())
                            .map(str::to_owned);
                        let url = asker["url"].as_str().map(str::to_owned);
                        Some((place, person, url))
                    } else {
                        Some(("a connector message".to_owned(), None, None))
                    }
                } else if body.get("from").is_some_and(|v| !v.is_null()) {
                    Some(("another agent".to_owned(), None, None))
                } else {
                    None
                };
            if let Some((pl_raw, per_raw, url_raw)) = src {
                let pl = shown(&pl_raw);
                let per = per_raw.map(|p| shown(&p));
                let idx = if let Some(&existing) = place_idx.get(&pl) {
                    existing
                } else if places.len() < LIMIT {
                    let i = places.len();
                    place_idx.insert(pl.clone(), i);
                    places.push((pl, Vec::new(), HashSet::new()));
                    i
                } else {
                    usize::MAX
                };
                if idx < places.len() {
                    if let Some(p) = per {
                        let entry = &mut places[idx];
                        if entry.2.len() < LIMIT && entry.2.insert(p.clone()) {
                            entry.1.push(p);
                        }
                    }
                }
                if let Some(u) = url_raw {
                    if urls.len() < 2 && !u.is_empty() {
                        let truncated = slice_utf16(&u, URL_LIMIT + 1);
                        if url_set.insert(truncated.clone()) {
                            urls.push(truncated);
                        }
                    }
                }
            }
        }
        if count < 256 {
            break;
        }
    }

    let out_places: Vec<Value> = places
        .into_iter()
        .map(|(place, people, _)| json!({ "place": place, "people": people }))
        .collect();
    Ok(json!({
        "kind": "bot-memory-sources",
        "sources": { "places": out_places, "urls": urls },
    }))
}

fn parse_memory_source_link(s: &str) -> Option<(String, String)> {
    let trimmed = s.trim_end();
    if !trimmed.ends_with('>') {
        return None;
    }
    let open = trimmed.rfind('<')?;
    let url = &trimmed[open + 1..trimmed.len() - 1];
    if !url.starts_with("https://")
        || url.is_empty()
        || url
            .chars()
            .any(|c| c.is_whitespace() || c == '<' || c == '>')
    {
        return None;
    }
    let prefix = trimmed[..open].trim_end();
    Some((prefix.to_owned(), url.to_owned()))
}

fn read_automation_result_notes(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Value, ReadError> {
    let floor = latest_clear_floor(conn, session, epoch)?;
    let mut stmt = conn.prepare_cached(
        "SELECT payload_json FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0
         AND kind='status' AND sequence>? ORDER BY sequence, sequence_index, ordinal",
    )?;
    let mut rows = stmt.query(params![session, epoch, floor])?;
    let mut items = Vec::new();
    let mut readers = Vec::new();
    let mut seen_readers = HashSet::new();
    while let Some(r) = rows.next()? {
        let pj = r.get::<_, String>(0)?;
        let item = decode_hydrated_item(conn, session, epoch, &pj)?;
        let body = &item["body"];
        if body.get("kind").and_then(Value::as_str) != Some("status") {
            continue;
        }
        let Some(note) = body.get("automationResult").and_then(Value::as_object) else {
            continue;
        };
        let valid_strings = [
            "automationId",
            "automationName",
            "botName",
            "runId",
            "result",
        ]
        .iter()
        .all(|k| note.get(*k).is_some_and(Value::is_string));
        let valid_trigger = matches!(
            note.get("trigger").and_then(Value::as_str),
            Some("schedule" | "event")
        );
        let valid_outcome = matches!(
            note.get("outcome").and_then(Value::as_str),
            Some("finished" | "couldNotFinish")
        );
        let valid_at = note.get("at").is_some_and(Value::is_number);
        let valid_sid = note.get("sessionId").is_none_or(Value::is_string);
        let valid_rw = note.get("readWith").is_none_or(Value::is_string);
        if !(valid_strings && valid_trigger && valid_outcome && valid_at && valid_sid && valid_rw) {
            continue;
        }
        if let Some(rw) = note.get("readWith").and_then(Value::as_str) {
            if seen_readers.insert(rw.to_owned()) {
                readers.push(rw.to_owned());
            }
        }
        items.push(item);
    }
    let mut submissions = Vec::new();
    for id in readers {
        if let Some(sub) = query_submission_by_id(conn, session, epoch, &id)? {
            submissions.push(sub);
        }
    }
    Ok(json!({
        "kind": "automation-result-notes",
        "snapshot": {
            "sessionId": session,
            "cursor": context_head(conn, session, epoch)?,
            "items": items,
            "submissions": submissions,
        }
    }))
}

fn read_turn_attribution(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let turn_id = req_str(op, "turnId")?;
    let through = req_i64(op, "through")?;
    let cursor = context_head(conn, session, epoch)?;

    let named: Option<String> = conn
        .query_row(
            "SELECT item_id FROM journal_items INDEXED BY journal_items_named_turn
             WHERE session_id=? AND epoch=? AND turn_id=? AND hidden=0 AND root=1 AND sequence<=?
             ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1",
            params![session, epoch, turn_id, through],
            |r| r.get(0),
        )
        .optional()?;
    let target_id = named.as_deref().unwrap_or(turn_id);
    let row = visible_item(conn, session, epoch, target_id)?
        .filter(|it| is_root_item(it) && it["sequence"].as_i64().unwrap_or(i64::MAX) <= through);
    let Some(row_item) = row else {
        return Ok(json!({
            "kind": "turn-attribution",
            "attribution": {
                "cursor": cursor,
                "turnItemId": Value::Null,
                "opener": Value::Null,
                "stamps": Value::Null,
                "messages": Value::Null,
            }
        }));
    };
    let row_item_id = row_item["itemId"].as_str().unwrap_or("").to_owned();
    let ended = |it: Option<Value>| -> Option<Value> {
        it.filter(|v| v["sequence"].as_i64().unwrap_or(i64::MAX) <= through)
    };
    let opener = match read_turn(&row_item["body"]) {
        None => {
            if row_item["body"]["kind"].as_str() == Some("message")
                && row_item["body"]["role"].as_str() == Some("user")
            {
                Some(row_item.clone())
            } else {
                None
            }
        }
        Some(turn) => match turn.get("userItemId").and_then(Value::as_str) {
            Some(uid) => {
                let cid = canonical_item_id(conn, session, epoch, uid)?;
                ended(visible_item(conn, session, epoch, &cid)?)
            }
            None => None,
        },
    };
    let mut stmt = conn.prepare_cached(
        "SELECT payload_json FROM journal_submission_attempts INDEXED BY journal_submission_steer
         WHERE session_id=? AND epoch=? AND current=1 AND steer_turn_item_id=?
         ORDER BY accepted_sequence, ordinal",
    )?;
    let mut rows = stmt.query(params![session, epoch, row_item_id])?;
    let mut submissions = Vec::new();
    while let Some(r) = rows.next()? {
        submissions.push(parse_json_str(&r.get::<_, String>(0)?)?);
    }
    let mut steer_items = Vec::new();
    for s in &submissions {
        if let Some(cid) = s["clientMessageId"].as_str() {
            if let Some(it) = ended(visible_item(conn, session, epoch, &submission_key(cid))?) {
                steer_items.push(it);
            }
        }
    }
    let mut messages = Vec::new();
    let mut seen_msg_ids = HashSet::new();
    if let Some(ref op_item) = opener {
        if let Some(id) = op_item["itemId"].as_str() {
            seen_msg_ids.insert(id.to_owned());
        }
        messages.push(op_item.clone());
    }
    for s in &submissions {
        if s["answeredInTurn"]["via"].as_str() == Some("steer")
            && s["answeredInTurn"]["turnItemId"].as_str() == Some(row_item_id.as_str())
        {
            if let Some(cid) = s["clientMessageId"].as_str() {
                let key = submission_key(cid);
                if let Some(found) = steer_items
                    .iter()
                    .find(|c| c["itemId"].as_str() == Some(key.as_str()))
                {
                    if seen_msg_ids.insert(key) {
                        messages.push(found.clone());
                    }
                }
            }
        }
    }
    let stamps = connector_reply_stamps_of(opener.as_ref(), &messages);
    Ok(json!({
        "kind": "turn-attribution",
        "attribution": {
            "cursor": cursor,
            "turnItemId": row_item_id,
            "opener": opener,
            "stamps": stamps,
            "messages": messages,
        }
    }))
}

fn connector_reply_stamps_of(opener: Option<&Value>, answered: &[Value]) -> Vec<Value> {
    let mut stamps: Vec<Value> = Vec::new();
    let mut index_by_key: HashMap<String, usize> = HashMap::new();
    let mut add_stamp = |stamp: &Value| {
        let Some(acct) = stamp.get("account").and_then(Value::as_str) else {
            return;
        };
        let Some(did) = stamp.get("deliveryId").and_then(Value::as_str) else {
            return;
        };
        let key = format!("{acct}\0{did}");
        if let Some(&idx) = index_by_key.get(&key) {
            if stamp.get("ownerAsked").and_then(Value::as_bool) == Some(true) {
                stamps[idx]["ownerAsked"] = Value::Bool(true);
            }
        } else {
            index_by_key.insert(key, stamps.len());
            stamps.push(stamp.clone());
        }
    };
    if let Some(op) = opener {
        if op["body"]["kind"].as_str() == Some("message") {
            if let Some(arr) = op["body"]["connectorClaim"]["origin"].as_array() {
                for s in arr {
                    add_stamp(s);
                }
            }
        }
    }
    for item in answered {
        let body = &item["body"];
        if body["kind"].as_str() == Some("message") {
            if let Some(deliv) = body.get("connectorDelivery").filter(|v| v.is_object()) {
                let mut copy = deliv.clone();
                if body["asker"]["role"].as_str() == Some("owner") {
                    copy["ownerAsked"] = Value::Bool(true);
                }
                add_stamp(&copy);
            }
        }
    }
    stamps
}

fn read_prompt_item(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let end = req_str(op, "end")?;
    let order = if end == "first" { "ASC" } else { "DESC" };
    let sql = format!(
        "SELECT payload_json FROM journal_items INDEXED BY journal_items_status_prompt
         WHERE session_id=? AND epoch=? AND hidden=0 AND prompt=1
         ORDER BY sequence {order}, sequence_index {order}, ordinal {order} LIMIT 1"
    );
    let raw: Option<String> = conn
        .query_row(&sql, params![session, epoch], |r| r.get(0))
        .optional()?;
    let item = match raw {
        Some(r) => Some(decode_hydrated_item(conn, session, epoch, &r)?),
        None => None,
    };
    Ok(json!({ "kind": "prompt-item", "item": item }))
}

fn read_latest_task_list(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Value, ReadError> {
    let mut stmt = conn.prepare_cached(
        "SELECT payload_json, turn_item_id FROM journal_items
         WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='tool-call'
         ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 300",
    )?;
    let mut rows = stmt.query(params![session, epoch])?;
    let mut expected_turn: Option<Option<String>> = None;
    while let Some(r) = rows.next()? {
        let pj = r.get::<_, String>(0)?;
        let tid = r.get::<_, Option<String>>(1)?;
        match &expected_turn {
            None => expected_turn = Some(tid.clone()),
            Some(first) if *first != tid => {
                return Ok(json!({ "kind": "latest-task-list", "list": Value::Null }))
            }
            _ => {}
        }
        let item = decode_hydrated_item(conn, session, epoch, &pj)?;
        let body = &item["body"];
        if body["kind"].as_str() == Some("tool-call") {
            if let Some(list) =
                normalize_task_list(body["name"].as_str().unwrap_or(""), &body["input"])
            {
                return Ok(json!({ "kind": "latest-task-list", "list": list }));
            }
        }
    }
    Ok(json!({ "kind": "latest-task-list", "list": Value::Null }))
}

fn normalize_task_list(name: &str, input: &Value) -> Option<Value> {
    let tool = match name.trim().to_ascii_lowercase().as_str() {
        "todowrite" => "todowrite",
        "update_plan" => "update_plan",
        _ => return None,
    };
    let parsed;
    let val = if let Some(s) = input.as_str() {
        parsed = serde_json::from_str::<Value>(s).ok()?;
        &parsed
    } else {
        input
    };
    let entries = val
        .get(if tool == "todowrite" { "todos" } else { "plan" })
        .and_then(Value::as_array)?;
    let mut tasks = Vec::new();
    for entry in entries {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let raw_content = obj
            .get(if tool == "todowrite" {
                "content"
            } else {
                "step"
            })
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let Some(content) = raw_content else {
            continue;
        };
        let status = match obj.get("status").and_then(Value::as_str) {
            Some("in_progress") => "in_progress",
            Some("inProgress") if tool == "update_plan" => "in_progress",
            Some("completed") => "completed",
            _ => "pending",
        };
        let mut t = Map::new();
        t.insert("content".to_owned(), Value::String(content.to_owned()));
        t.insert("status".to_owned(), Value::String(status.to_owned()));
        if tool == "todowrite" {
            if let Some(af) = obj
                .get("activeForm")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                t.insert("activeForm".to_owned(), Value::String(af.to_owned()));
            }
        }
        tasks.push(Value::Object(t));
    }
    if !entries.is_empty() && tasks.is_empty() {
        return None;
    }
    let mut out = Map::new();
    out.insert("tasks".to_owned(), Value::Array(tasks));
    if tool == "update_plan" {
        if let Some(exp) = val
            .get("explanation")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            out.insert("explanation".to_owned(), Value::String(exp.to_owned()));
        }
    }
    Some(Value::Object(out))
}

fn read_run_mentions(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let run_id = req_str(op, "runId")?;
    let mut stmt = conn.prepare_cached(
        "SELECT payload_json FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0
         AND ((kind='message' AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.automationRun.runId') END)=?)
           OR (kind='automation-run-not-started' AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.body.run.runId') END)=?))
         ORDER BY sequence, sequence_index, ordinal",
    )?;
    let mut rows = stmt.query(params![session, epoch, run_id, run_id])?;
    let mut items = Vec::new();
    while let Some(r) = rows.next()? {
        items.push(decode_hydrated_item(
            conn,
            session,
            epoch,
            &r.get::<_, String>(0)?,
        )?);
    }
    let mut id_stmt = conn.prepare_cached(
        "SELECT message_id FROM journal_submission_attempts send
         WHERE session_id=? AND epoch=? AND current=1 AND (
           EXISTS(SELECT 1 FROM journal_submission_attempts attempt WHERE attempt.session_id=send.session_id
             AND attempt.epoch=send.epoch AND attempt.message_id=send.message_id
             AND (CASE WHEN json_valid(attempt.admission_body_json) THEN json_extract(attempt.admission_body_json,'$.automationRun.runId') END)=?)
           OR EXISTS(SELECT 1 FROM journal_queue_cards card WHERE card.session_id=send.session_id
             AND card.epoch=send.epoch AND card.message_id=send.message_id
             AND (CASE WHEN json_valid(card.payload_json) THEN json_extract(card.payload_json,'$.body.automationRun.runId') END)=?))
         ORDER BY ordinal",
    )?;
    let mut id_rows = id_stmt.query(params![session, epoch, run_id, run_id])?;
    let mut ids = Vec::new();
    while let Some(r) = id_rows.next()? {
        ids.push(r.get::<_, String>(0)?);
    }
    let val_ids: Vec<Value> = ids.into_iter().map(Value::String).collect();
    let mut sent = Vec::new();
    for chunk in val_ids.chunks(128) {
        sent.extend(read_source_items_slice(conn, session, epoch, chunk)?);
    }
    Ok(json!({ "kind": "run-mentions", "items": items, "sent": sent }))
}

fn read_turn_ran_since(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let opened_at = op.get("openedAt").and_then(Value::as_i64);
    let ran = conn
        .query_row(
            "SELECT 1 FROM journal_items INDEXED BY journal_items_kind
             WHERE session_id=? AND epoch=? AND hidden=0 AND kind='turn'
               AND (? IS NULL OR lifecycle_state IS 'running' OR turn_completed_at IS NULL OR turn_completed_at>=?)
             LIMIT 1",
            params![session, epoch, opened_at, opened_at],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    Ok(json!({ "kind": "turn-ran-since", "ran": ran }))
}

fn read_ended_turn_count(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Value, ReadError> {
    let count: i64 = if has_table(conn, "journal_ended_turn_counts")? {
        conn.query_row(
            "SELECT count FROM journal_ended_turn_counts WHERE session_id=? AND epoch=?",
            params![session, epoch],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0)
    } else {
        conn.query_row(
            "SELECT COUNT(DISTINCT turn_id) AS count FROM journal_items INDEXED BY journal_items_turn_marker
             WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1 AND context_clear=0
               AND lifecycle_state IS NOT 'running'",
            params![session, epoch],
            |r| r.get(0),
        )?
    };
    Ok(json!({ "kind": "ended-turn-count", "count": count }))
}

fn read_send_fingerprints(
    conn: &Connection,
    session: &str,
    epoch: &str,
) -> Result<Value, ReadError> {
    let mut stmt = conn.prepare_cached(
        "SELECT message_id, fingerprint FROM journal_submission_attempts
         WHERE session_id=? AND epoch=? AND current=1 ORDER BY ordinal",
    )?;
    let mut rows = stmt.query(params![session, epoch])?;
    let mut sends = Vec::new();
    while let Some(r) = rows.next()? {
        sends.push(json!({
            "clientMessageId": r.get::<_, String>(0)?,
            "fingerprint": r.get::<_, String>(1)?,
        }));
    }
    Ok(json!({ "kind": "send-fingerprints", "sends": sends }))
}

fn read_operation_sent(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let op_id = req_str(op, "operationId")?;
    let sent = conn
        .query_row(
            "SELECT 1 FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND current=1
             AND (message_id=? OR (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedMessageId') END)=?)
             LIMIT 1",
            params![session, epoch, op_id, op_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    Ok(json!({ "kind": "operation-sent", "sent": sent }))
}

fn read_accepted_send_of_row(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let item_id = op.get("itemId").and_then(Value::as_str);
    let raw: Option<String> = conn
        .query_row(
            "SELECT payload_json FROM journal_submission_attempts
             WHERE session_id=? AND epoch=? AND current=1 AND dispatch_state='accepted'
               AND (provider_item_id IS ? OR item_id IS ?) ORDER BY ordinal DESC LIMIT 1",
            params![session, epoch, item_id, item_id],
            |r| r.get(0),
        )
        .optional()?;
    let submission = match raw {
        Some(r) => parse_json_str(&r)?,
        None => Value::Null,
    };
    Ok(json!({ "kind": "accepted-send-of-row", "submission": submission }))
}

fn read_first_submitted_prompt(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let since_ms = req_i64(op, "sinceMs")?;
    let mut after_sa = since_ms;
    let mut after_ord = -MAX_SAFE_INT;
    let mut after_mid = String::new();
    let mut scanned = 0usize;
    let mut page_size = 4usize;
    let mut best: Option<(String, i64, i64, i64, i64)> = None; // (prompt, submittedAt, seq, seqIdx, ord)

    let mut sub_stmt = conn.prepare_cached(
        "SELECT item_id, submitted_at, ordinal, message_id
         FROM journal_submission_attempts INDEXED BY journal_submission_order
         WHERE session_id=? AND epoch=? AND current=1 AND request_failure=0
           AND (submitted_at, ordinal, message_id) > (?, ?, ?)
         ORDER BY submitted_at, ordinal, message_id LIMIT ?",
    )?;
    let user_cond = "i.hidden=0 AND i.root=1 AND i.kind='message' AND i.message_role='user' AND i.command_entry=0";
    let item_sql = format!(
        "SELECT i.payload_json AS payload_json, i.sequence AS sequence, i.sequence_index AS sequence_index, i.ordinal AS ordinal
         FROM journal_items i
         WHERE i.session_id=? AND i.epoch=? AND i.item_id=? AND {user_cond}
           AND NOT EXISTS (SELECT 1 FROM journal_item_aliases o WHERE o.session_id=? AND o.epoch=? AND o.provider_item_id=i.item_id)
         UNION ALL
         SELECT i.payload_json, i.sequence, i.sequence_index, i.ordinal
         FROM journal_item_aliases a INDEXED BY journal_item_aliases_target
         CROSS JOIN journal_items i ON i.session_id=? AND i.epoch=? AND i.item_id=a.provider_item_id
         WHERE a.session_id=? AND a.epoch=? AND a.item_id=? AND {user_cond}"
    );
    let mut item_stmt = conn.prepare_cached(&item_sql)?;

    loop {
        let mut page = Vec::new();
        {
            let mut rows = sub_stmt.query(params![
                session,
                epoch,
                after_sa,
                after_ord,
                after_mid,
                page_size as i64
            ])?;
            while let Some(r) = rows.next()? {
                page.push((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ));
            }
        }
        let page_len = page.len();
        for (item_id, submitted_at, ord, mid) in page {
            if let Some((_, best_sa, _, _, _)) = &best {
                if submitted_at > *best_sa {
                    let b = best.unwrap();
                    return Ok(json!({
                        "kind": "first-submitted-prompt",
                        "first": { "kind": "found", "prompt": b.0, "submittedAt": b.1, "sequence": b.2 }
                    }));
                }
            }
            scanned += 1;
            if scanned > FIRST_PROMPT_SCAN_LIMIT {
                return Ok(json!({
                    "kind": "first-submitted-prompt",
                    "first": { "kind": "incomplete" }
                }));
            }
            let mut matches = item_stmt.query(params![
                session, epoch, item_id, session, epoch, session, epoch, session, epoch, item_id
            ])?;
            while let Some(m) = matches.next()? {
                let pj = m.get::<_, String>(0)?;
                let seq = m.get::<_, i64>(1)?;
                let si = m.get::<_, i64>(2)?;
                let m_ord = m.get::<_, i64>(3)?;
                let item = decode_hydrated_item(conn, session, epoch, &pj)?;
                let prompt = first_structured_prompt(&[item]);
                if prompt.is_empty() {
                    continue;
                }
                let replace = match &best {
                    None => true,
                    Some((_, _, bseq, bsi, bord)) => (seq, si, m_ord) < (*bseq, *bsi, *bord),
                };
                if replace {
                    best = Some((prompt, submitted_at, seq, si, m_ord));
                }
            }
            after_sa = submitted_at;
            after_ord = ord;
            after_mid = mid;
        }
        if page_len < page_size {
            let res = match best {
                Some((p, sa, seq, _, _)) => {
                    json!({ "kind": "found", "prompt": p, "submittedAt": sa, "sequence": seq })
                }
                None => json!({ "kind": "none" }),
            };
            return Ok(json!({ "kind": "first-submitted-prompt", "first": res }));
        }
        page_size = (page_size * 2).min(64);
    }
}

// ---------- operation-window ----------

#[derive(Clone)]
struct WinSend {
    message_id: String,
    item_id: String,
    ordinal: i64,
    dispatch_state: String,
    recovered: bool,
    provider_item_id: Option<String>,
    queued_message_id: Option<String>,
    submitted_sequence: Option<i64>,
    positions: Vec<i64>,
    answered_sequence: Option<i64>,
}

fn send_unanswered(s: &WinSend) -> bool {
    s.dispatch_state == "pending" || (s.dispatch_state == "unknown" && !s.recovered)
}

fn read_send_heads(
    conn: &Connection,
    session: &str,
    epoch: &str,
    where_clause: &str,
    extra_params: &[rusqlite::types::Value],
    index: Option<&str>,
    limit: Option<usize>,
) -> Result<Vec<WinSend>, ReadError> {
    let idx = if let Some(idx_name) = index {
        if has_index(conn, idx_name)? {
            format!("INDEXED BY {idx_name}")
        } else {
            String::new()
        }
    } else {
        String::new()
    };
    let tail = match limit {
        Some(lim) => format!("LIMIT {lim}"),
        None => "ORDER BY ordinal".to_owned(),
    };
    let at = |col: &str| {
        format!(
            "(SELECT sequence FROM journal_items item WHERE item.session_id=send.session_id AND item.epoch=send.epoch AND item.item_id={col} AND item.hidden=0)"
        )
    };
    let sql = format!(
        "SELECT message_id,item_id,ordinal,dispatch_state,recovered,provider_item_id,submitted_sequence,
          (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedMessageId') END) AS queued_message_id,
          {} AS opener_sequence, {} AS provider_sequence,
          {} AS answered_sequence
         FROM journal_submission_attempts send {idx} WHERE session_id=? AND epoch=? AND current=1 {where_clause} {tail}",
        at("send.item_id"),
        at("send.provider_item_id"),
        at("(CASE WHEN json_valid(send.payload_json) THEN json_extract(send.payload_json,'$.answeredInTurn.turnItemId') END)")
    );
    let mut p: Vec<rusqlite::types::Value> =
        vec![session.to_owned().into(), epoch.to_owned().into()];
    p.extend(extra_params.iter().cloned());
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(rusqlite::params_from_iter(p))?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let os: Option<i64> = r.get(8)?;
        let ps: Option<i64> = r.get(9)?;
        let ans: Option<i64> = r.get(10)?;
        let mut positions = Vec::new();
        for v in [os, ps, ans].into_iter().flatten() {
            positions.push(v);
        }
        out.push(WinSend {
            message_id: r.get(0)?,
            item_id: r.get(1)?,
            ordinal: r.get(2)?,
            dispatch_state: r.get(3)?,
            recovered: r.get::<_, i64>(4)? == 1,
            provider_item_id: r.get(5)?,
            queued_message_id: r.get(7)?,
            submitted_sequence: r.get(6)?,
            positions,
            answered_sequence: ans,
        });
    }
    Ok(out)
}

fn bounded_sends<F>(
    conn: &Connection,
    session: &str,
    epoch: &str,
    initial: &[WinSend],
    more: &[WinSend],
    cap_older: Option<(usize, &F)>,
) -> Result<Option<Vec<WinSend>>, ReadError>
where
    F: Fn(&WinSend) -> bool,
{
    let mut by_id: HashMap<String, WinSend> = HashMap::new();
    for s in initial {
        by_id.insert(s.message_id.clone(), s.clone());
    }
    let mut added: Vec<WinSend> = Vec::new();
    let mut seen_more = HashSet::new();
    for s in more {
        if !by_id.contains_key(&s.message_id) && seen_more.insert(s.message_id.clone()) {
            added.push(s.clone());
        }
    }
    let most = cap_older.map(|(cap, _)| by_id.len() + added.len() + cap);
    while !added.is_empty() {
        for s in &added {
            by_id.insert(s.message_id.clone(), s.clone());
        }
        if let Some((_, older_fn)) = cap_older {
            if most.is_some_and(|m| by_id.len() > m) || added.iter().any(older_fn) {
                return Ok(None);
            }
        }
        let limit = most.map(|m| m + 1);
        let mut providers = Vec::new();
        let mut p_seen = HashSet::new();
        let mut cards = Vec::new();
        let mut c_seen = HashSet::new();
        for s in &added {
            if let Some(ref p) = s.provider_item_id {
                if p_seen.insert(p.clone()) {
                    providers.push(p.clone());
                }
            }
            if let Some(ref c) = s.queued_message_id {
                if c_seen.insert(c.clone()) {
                    cards.push(c.clone());
                }
            }
        }
        let mut related = Vec::new();
        if !providers.is_empty() {
            let pjson = serde_json::to_string(&providers).unwrap_or_else(|_| "[]".to_owned());
            let found = read_send_heads(
                conn,
                session,
                epoch,
                "AND provider_item_id IN (SELECT value FROM json_each(?))",
                &[pjson.into()],
                Some("journal_submission_provider_item"),
                limit,
            )?;
            if limit.is_some_and(|lim| found.len() >= lim) {
                return Ok(None);
            }
            related.extend(found);
        }
        if !cards.is_empty() {
            let cjson = serde_json::to_string(&cards).unwrap_or_else(|_| "[]".to_owned());
            let found = read_send_heads(
                conn,
                session,
                epoch,
                "AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedMessageId') END) IN (SELECT value FROM json_each(?))",
                &[cjson.into()],
                Some("journal_submission_queued_card"),
                limit,
            )?;
            if limit.is_some_and(|lim| found.len() >= lim) {
                return Ok(None);
            }
            related.extend(found);
        }
        let mut next_added = Vec::new();
        let mut seen_rel = HashSet::new();
        for s in related {
            if !by_id.contains_key(&s.message_id) && seen_rel.insert(s.message_id.clone()) {
                next_added.push(s);
            }
        }
        added = next_added;
    }
    let mut out: Vec<WinSend> = by_id.into_values().collect();
    out.sort_by_key(|s| s.ordinal);
    Ok(Some(out))
}

fn placed_sends(
    conn: &Connection,
    session: &str,
    epoch: &str,
    start: i64,
    end: i64,
    limit: Option<usize>,
) -> Result<Option<Vec<WinSend>>, ReadError> {
    if limit.is_some() {
        let cnt: i64 = conn.query_row(
            "SELECT COUNT(*) FROM (SELECT 1 FROM journal_items INDEXED BY journal_items_send_place
             WHERE session_id=? AND epoch=? AND hidden=0 AND (kind IS NULL OR kind NOT IN ('tool-call','diff'))
               AND sequence>=? AND sequence<? LIMIT ?)",
            params![session, epoch, start, end, RECENT_ROW_CAP + 1],
            |r| r.get(0),
        )?;
        if cnt > RECENT_ROW_CAP {
            return Ok(None);
        }
    }
    let place = "(SELECT item_id FROM journal_items INDEXED BY journal_items_send_place
      WHERE session_id=? AND epoch=? AND hidden=0 AND (kind IS NULL OR kind NOT IN ('tool-call','diff')) AND sequence>=? AND sequence<?)";
    let place_plus = "(SELECT +item_id FROM journal_items INDEXED BY journal_items_send_place
      WHERE session_id=? AND epoch=? AND hidden=0 AND (kind IS NULL OR kind NOT IN ('tool-call','diff')) AND sequence>=? AND sequence<?)";
    let range_p = [
        session.to_owned().into(),
        epoch.to_owned().into(),
        start.into(),
        end.into(),
    ];
    let mut by_id: HashMap<String, WinSend> = HashMap::new();
    let queries = [
        (
            format!("AND item_id IN {place}"),
            range_p.as_slice(),
            Some("journal_submission_item"),
        ),
        (
            format!("AND provider_item_id IN {place}"),
            range_p.as_slice(),
            Some("journal_submission_provider_item"),
        ),
        (
            format!("AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.answeredInTurn.turnItemId') END) IN {place_plus}"),
            range_p.as_slice(),
            Some("journal_submission_answered_turn"),
        ),
    ];
    for (clause, p, idx) in queries {
        let found = read_send_heads(conn, session, epoch, &clause, p, idx, limit)?;
        if limit.is_some_and(|lim| found.len() >= lim) {
            return Ok(None);
        }
        for s in found {
            by_id.insert(s.message_id.clone(), s);
        }
    }
    let sub_p = [start.into(), end.into()];
    let sub_found = read_send_heads(
        conn,
        session,
        epoch,
        "AND submitted_sequence>=? AND submitted_sequence<?",
        &sub_p,
        Some("journal_submission_submitted"),
        limit,
    )?;
    if limit.is_some_and(|lim| sub_found.len() >= lim) {
        return Ok(None);
    }
    for s in sub_found {
        by_id.insert(s.message_id.clone(), s);
    }
    Ok(Some(by_id.into_values().collect()))
}

fn kept_sends(
    sends: &[WinSend],
    ops: &HashSet<String>,
    start: Option<i64>,
    end: Option<i64>,
    anchors_only: bool,
) -> Vec<WinSend> {
    let after = |pos: i64| start.is_some_and(|s| pos >= s && end.is_none_or(|e| pos < e));
    let mut kept_ids = HashSet::new();
    let mut frontier = Vec::new();
    for s in sends {
        let in_win = ops.contains(&s.message_id)
            || s.positions.iter().copied().any(after)
            || (send_unanswered(s) && (!anchors_only || s.positions.iter().copied().all(after)));
        if in_win && kept_ids.insert(s.message_id.clone()) {
            frontier.push(s);
        }
    }
    let mut families: HashMap<String, Vec<&WinSend>> = HashMap::new();
    let family_keys = |s: &WinSend| -> Vec<String> {
        let mut k = Vec::new();
        if let Some(ref p) = s.provider_item_id {
            k.push(format!("p:{p}"));
        }
        if let Some(ref c) = s.queued_message_id {
            k.push(format!("c:{c}"));
        }
        k
    };
    for s in sends {
        for k in family_keys(s) {
            families.entry(k).or_default().push(s);
        }
    }
    while let Some(s) = frontier.pop() {
        for k in family_keys(s) {
            if let Some(members) = families.remove(&k) {
                for m in members {
                    if kept_ids.insert(m.message_id.clone()) {
                        frontier.push(m);
                    }
                }
            }
        }
    }
    sends
        .iter()
        .filter(|s| kept_ids.contains(&s.message_id))
        .cloned()
        .collect()
}

fn margin_before(
    conn: &Connection,
    session: &str,
    epoch: &str,
    seq: i64,
    indexed_only: bool,
) -> Result<i64, ReadError> {
    let newest_before = |index: &str,
                         indexed: &str,
                         test: &str,
                         s: i64|
     -> Result<Option<i64>, ReadError> {
        if !indexed_only {
            let sql = format!(
                "SELECT MAX(sequence) FROM journal_items INDEXED BY {index}
                 WHERE session_id=? AND epoch=? AND hidden=0 AND {indexed} AND sequence<? AND {test}"
            );
            return Ok(conn.query_row(&sql, params![session, epoch, s], |r| r.get(0))?);
        }
        let sql = format!(
            "SELECT sequence FROM (SELECT sequence, root, kind, message_role FROM journal_items INDEXED BY {index}
             WHERE session_id=? AND epoch=? AND hidden=0 AND {indexed} AND sequence<? ORDER BY sequence DESC LIMIT ?)
             WHERE {test} LIMIT 1"
        );
        if let Some(at) = conn
            .query_row(
                &sql,
                params![session, epoch, s, INDEXED_ONLY_ROW_CAP + 1],
                |r| r.get::<_, i64>(0),
            )
            .optional()?
        {
            return Ok(Some(at));
        }
        let more_sql = format!(
            "SELECT 1 FROM journal_items INDEXED BY {index}
             WHERE session_id=? AND epoch=? AND hidden=0 AND {indexed} AND sequence<? ORDER BY sequence DESC LIMIT 1 OFFSET ?"
        );
        if conn
            .query_row(
                &more_sql,
                params![session, epoch, s, INDEXED_ONLY_ROW_CAP],
                |_| Ok(()),
            )
            .optional()?
            .is_some()
        {
            return Err(ReadError::Message(
                "journal window needs the whole conversation".to_owned(),
            ));
        }
        Ok(None)
    };
    let Some(turn) = newest_before(
        "journal_items_status_turn",
        "turn_id IS NOT NULL",
        "root=1",
        seq,
    )?
    else {
        return Ok(0);
    };
    Ok(newest_before(
        "journal_items_root_position",
        "root=1",
        "kind='message' AND message_role='user'",
        turn,
    )?
    .unwrap_or(0))
}

fn margin_after(
    conn: &Connection,
    session: &str,
    epoch: &str,
    seq: i64,
) -> Result<Option<i64>, ReadError> {
    Ok(conn.query_row(
        "SELECT MIN(sequence) FROM journal_items INDEXED BY journal_items_status_turn
         WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL AND root=1 AND sequence>?",
        params![session, epoch, seq],
        |r| r.get(0),
    )?)
}

fn read_operation_window(
    conn: &Connection,
    session: &str,
    epoch: &str,
    op: &Value,
) -> Result<Value, ReadError> {
    let anchors = &op["anchors"];
    let bounded = anchors["throughAnchoredTurns"].as_bool() == Some(true);
    let op_ids: Vec<String> = anchors["operationIds"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let item_ids: Vec<String> = anchors["itemIds"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let turn_ids: Vec<String> = anchors["turnIds"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let latest_ended = anchors["latestEndedTurn"].as_bool() == Some(true);
    let latest_turns = anchors.get("latestTurns").and_then(Value::as_i64);
    let after_sequence = anchors.get("afterSequence").and_then(Value::as_i64);
    let observed_since = anchors.get("observedSince").and_then(Value::as_i64);
    let anchors_only = anchors["anchorsOnly"].as_bool() == Some(true);
    let indexed_only = anchors["indexedOnly"].as_bool() == Some(true);
    let without_turn_ahead = anchors["withoutTurnAhead"].as_bool() == Some(true);
    let without_tool_output = anchors["withoutToolOutput"].as_bool() == Some(true);
    let turn_shape = anchors["turnShape"].as_bool() == Some(true);
    let send_turn_evidence = anchors["sendTurnEvidence"].as_bool() == Some(true);

    if bounded
        && (!item_ids.is_empty()
            || !turn_ids.is_empty()
            || latest_ended
            || latest_turns.is_some()
            || after_sequence.is_some()
            || observed_since.is_some())
    {
        return Err(ReadError::Message(
            "a window through its anchored turns is anchored by operation ids alone".to_owned(),
        ));
    }
    let newest_only = !bounded
        && latest_turns.is_some()
        && op_ids.is_empty()
        && item_ids.is_empty()
        && turn_ids.is_empty()
        && !latest_ended
        && after_sequence.is_none()
        && observed_since.is_none();
    if indexed_only && !newest_only {
        return Err(ReadError::Message(
            "an indexed-only window is anchored by its newest turns alone".to_owned(),
        ));
    }

    let consumed_as_of = |oid: &str| -> Result<Option<String>, ReadError> {
        Ok(conn
            .query_row(
                "SELECT (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.consumedAs') END)
                 FROM journal_queue_cards WHERE session_id=? AND epoch=? AND message_id=?",
                params![session, epoch, oid],
                |r| r.get(0),
            )
            .optional()?
            .flatten())
    };
    let seeded: Option<Vec<WinSend>> = if bounded {
        let mut ids = Vec::new();
        for oid in &op_ids {
            ids.push(oid.clone());
            if let Some(ca) = consumed_as_of(oid)? {
                ids.push(ca);
            }
        }
        let ids_json = serde_json::to_string(&ids).unwrap_or_else(|_| "[]".to_owned());
        let oids_json = serde_json::to_string(&op_ids).unwrap_or_else(|_| "[]".to_owned());
        let mut init = read_send_heads(
            conn,
            session,
            epoch,
            "AND message_id IN (SELECT value FROM json_each(?))",
            &[ids_json.into()],
            Some("journal_submission_head"),
            None,
        )?;
        init.extend(read_send_heads(
            conn,
            session,
            epoch,
            "AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.queuedMessageId') END) IN (SELECT value FROM json_each(?))",
            &[oids_json.into()],
            Some("journal_submission_queued_card"),
            None,
        )?);
        let bounded =
            bounded_sends::<fn(&WinSend) -> bool>(conn, session, epoch, &[], &init, None)?
                .unwrap_or_default();
        Some(bounded)
    } else if newest_only {
        let lim = RECENT_FAMILY_CAP + 1;
        let found = read_send_heads(
            conn,
            session,
            epoch,
            "AND (dispatch_state='pending' OR (dispatch_state='unknown' AND recovered=0))",
            &[],
            Some("journal_submission_recovery"),
            Some(lim),
        )?;
        if found.len() >= lim {
            None
        } else {
            Some(found)
        }
    } else {
        Some(read_send_heads(conn, session, epoch, "", &[], None, None)?)
    };

    let recent = newest_only && seeded.is_some();
    let mut indexed = bounded || recent;
    let mut sends = match seeded {
        Some(s) => s,
        None => {
            if indexed_only {
                return Err(ReadError::Message(
                    "journal window needs the whole conversation".to_owned(),
                ));
            }
            read_send_heads(conn, session, epoch, "", &[], None, None)?
        }
    };

    let row_set: HashSet<&str> = item_ids.iter().map(String::as_str).collect();
    let mut operations: HashSet<String> = HashSet::new();
    for s in &sends {
        if row_set.contains(s.item_id.as_str())
            || s.provider_item_id
                .as_deref()
                .is_some_and(|p| row_set.contains(p))
        {
            operations.insert(s.message_id.clone());
        }
    }
    for oid in &op_ids {
        let ca = consumed_as_of(oid)?;
        for s in &sends {
            if s.message_id == *oid
                || s.queued_message_id.as_deref() == Some(oid.as_str())
                || ca.as_deref() == Some(s.message_id.as_str())
            {
                operations.insert(s.message_id.clone());
            }
        }
    }

    // anchorPositions
    let mut item_at_stmt = conn.prepare_cached(
        "SELECT sequence, opener_item_id FROM journal_items
         WHERE session_id=? AND epoch=? AND hidden=0 AND item_id=COALESCE(
           (SELECT item_id FROM journal_item_aliases WHERE session_id=? AND epoch=? AND provider_item_id=?), ?)",
    )?;
    let mut anchor_rows: Vec<(i64, Option<String>)> = Vec::new();
    for iid in &item_ids {
        if let Some(r) = item_at_stmt
            .query_row(params![session, epoch, session, epoch, iid, iid], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?
        {
            anchor_rows.push(r);
        }
    }
    let mut named_stmt = conn.prepare_cached(
        "SELECT sequence, opener_item_id FROM journal_items INDEXED BY journal_items_named_turn
         WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id=?",
    )?;
    for tid in &turn_ids {
        let mut rs = named_stmt.query(params![session, epoch, tid])?;
        while let Some(r) = rs.next()? {
            anchor_rows.push((r.get(0)?, r.get(1)?));
        }
    }
    if latest_ended {
        if let Some(r) = conn
            .query_row(
                "SELECT sequence, opener_item_id FROM journal_items INDEXED BY journal_items_kind
                 WHERE session_id=? AND epoch=? AND hidden=0 AND kind='turn' AND lifecycle_state IS NOT 'running'
                 ORDER BY COALESCE(turn_completed_at,0) DESC, sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1",
                params![session, epoch],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
        {
            anchor_rows.push(r);
        }
    }
    let mut anchor_at: Vec<i64> = Vec::new();
    for (seq, opener_id) in anchor_rows {
        anchor_at.push(seq);
        if let Some(oid) = opener_id {
            if let Some((oseq, _)) = item_at_stmt
                .query_row(params![session, epoch, session, epoch, oid, oid], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))
                })
                .optional()?
            {
                anchor_at.push(oseq);
            }
        }
    }
    if let Some(lt) = latest_turns {
        let mut stmt = conn.prepare_cached(
            "SELECT sequence FROM journal_items INDEXED BY journal_items_status_turn
             WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL AND root=1
             ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?",
        )?;
        let mut rs = stmt.query(params![session, epoch, lt])?;
        let mut seqs = Vec::new();
        while let Some(r) = rs.next()? {
            seqs.push(r.get::<_, i64>(0)?);
        }
        anchor_at.push(if (seqs.len() as i64) < lt {
            0
        } else {
            *seqs.last().unwrap_or(&0)
        });
    }
    if let Some(aseq) = after_sequence {
        anchor_at.push(aseq + 1);
    }
    if let Some(since) = observed_since {
        anchor_at.push(observed_since_position(conn, session, epoch, since)?);
    }

    let mut reaches: Vec<(i64, bool)> = Vec::new();
    let mut anchored: Vec<i64> = Vec::new();
    let mut opener_seq_stmt = conn.prepare_cached(
        "SELECT sequence FROM journal_items INDEXED BY journal_items_opener
         WHERE session_id=? AND epoch=? AND hidden=0 AND opener_item_id=? AND root=1 AND turn_id IS NOT NULL",
    )?;
    for s in &sends {
        if operations.contains(&s.message_id) {
            let mut turns = Vec::new();
            let mut keys = vec![submission_key(&s.message_id)];
            if let Some(ref pid) = s.provider_item_id {
                keys.push(pid.clone());
            }
            for k in keys {
                let mut rs = opener_seq_stmt.query(params![session, epoch, k])?;
                while let Some(r) = rs.next()? {
                    turns.push(r.get::<_, i64>(0)?);
                }
            }
            let mut at = s.positions.clone();
            at.extend(turns.iter().copied());
            if let Some(&max_at) = at.iter().max() {
                reaches.push((max_at, !turns.is_empty() || s.answered_sequence.is_some()));
                anchored.extend(at);
            } else {
                anchored.push(s.submitted_sequence.unwrap_or(0));
            }
        } else if send_unanswered(s) && !anchors_only {
            anchored.extend(s.positions.iter().copied());
        }
    }
    anchored.extend(anchor_at.iter().copied());

    let earliest = anchored.into_iter().min();
    if recent {
        let newest_anchor = anchor_at.iter().copied().min().unwrap_or(i64::MAX);
        let reaches_before = |list: &[WinSend], ear: Option<i64>, first: i64| -> bool {
            ear.unwrap_or(i64::MAX) < first
                || list.iter().any(|s| {
                    s.submitted_sequence.unwrap_or(i64::MAX) < first
                        || s.positions.iter().any(|&p| p < first)
                })
        };
        let older = |s: &WinSend| {
            !anchors_only && reaches_before(std::slice::from_ref(s), None, newest_anchor)
        };
        let fresh_opt = if earliest.unwrap_or(i64::MAX) < newest_anchor || sends.iter().any(older) {
            None
        } else if let Some(walked) = bounded_sends(
            conn,
            session,
            epoch,
            &[],
            &sends,
            Some((RECENT_FAMILY_CAP, &older)),
        )? {
            let held = kept_sends(
                &walked,
                &operations,
                Some(newest_anchor),
                None,
                anchors_only,
            );
            if reaches_before(&held, earliest, newest_anchor) {
                None
            } else {
                Some(walked)
            }
        } else {
            None
        };
        if let Some(fresh) = fresh_opt {
            sends = fresh;
        } else {
            indexed = false;
            if indexed_only {
                return Err(ReadError::Message(
                    "journal window needs the whole conversation".to_owned(),
                ));
            }
            sends = read_send_heads(conn, session, epoch, "", &[], None, None)?;
        }
    }

    let mut start = match earliest {
        None => None,
        Some(e) => Some(if without_turn_ahead {
            e
        } else {
            margin_before(conn, session, epoch, e, indexed_only)?
        }),
    };
    let end = if earliest.is_some() && bounded && !reaches.is_empty() {
        let mut max_end = Some(0i64);
        for (last, placed) in reaches {
            let after = margin_after(conn, session, epoch, last)?;
            let reach = match after {
                Some(a) if !placed => margin_after(conn, session, epoch, a)?,
                other => other,
            };
            match (max_end, reach) {
                (_, None) | (None, _) => max_end = None,
                (Some(me), Some(r)) => max_end = Some(me.max(r)),
            }
        }
        max_end
    } else {
        None
    };

    if indexed {
        if let Some(st) = start {
            let lim = if recent {
                Some(RECENT_FAMILY_CAP + 1)
            } else {
                None
            };
            let placed = placed_sends(conn, session, epoch, st, end.unwrap_or(MAX_SAFE_INT), lim)?;
            let walked = match placed {
                Some(p) => {
                    if recent {
                        let older = |s: &WinSend| {
                            s.submitted_sequence.unwrap_or(i64::MAX) < st
                                || s.positions.iter().any(|&pos| pos < st)
                        };
                        bounded_sends(
                            conn,
                            session,
                            epoch,
                            &sends,
                            &p,
                            Some((RECENT_FAMILY_CAP, &older)),
                        )?
                    } else {
                        bounded_sends::<fn(&WinSend) -> bool>(
                            conn, session, epoch, &sends, &p, None,
                        )?
                    }
                }
                None => None,
            };
            if let Some(w) = walked {
                sends = w;
            } else {
                indexed = false;
                if indexed_only {
                    return Err(ReadError::Message(
                        "journal window needs the whole conversation".to_owned(),
                    ));
                }
                sends = read_send_heads(conn, session, epoch, "", &[], None, None)?;
            }
        }
    }

    let mut kept;
    loop {
        kept = kept_sends(&sends, &operations, start, end, anchors_only);
        let mut next = start;
        for s in &kept {
            for &p in &s.positions {
                next = Some(next.map_or(p, |n| n.min(p)));
            }
            if let Some(ss) = s.submitted_sequence {
                next = Some(next.map_or(ss, |n| n.min(ss)));
            }
        }
        let Some(nx) = next else {
            break;
        };
        if start.is_some_and(|st| nx >= st) {
            break;
        }
        if recent && indexed {
            indexed = false;
            if indexed_only {
                return Err(ReadError::Message(
                    "journal window needs the whole conversation".to_owned(),
                ));
            }
            sends = read_send_heads(conn, session, epoch, "", &[], None, None)?;
        } else if indexed {
            if let Some(st) = start {
                let more = placed_sends(conn, session, epoch, nx, st, None)?.unwrap_or_default();
                if let Some(w) = bounded_sends::<fn(&WinSend) -> bool>(
                    conn, session, epoch, &sends, &more, None,
                )? {
                    sends = w;
                }
            }
        }
        start = Some(nx);
    }

    let items = match start {
        None => Vec::new(),
        Some(st) => {
            let ev_ids = if send_turn_evidence {
                Some(
                    kept.iter()
                        .map(|s| submission_key(&s.message_id))
                        .collect::<Vec<_>>(),
                )
            } else {
                None
            };
            read_operation_window_items(
                conn,
                session,
                epoch,
                st,
                end,
                without_tool_output,
                turn_shape,
                indexed_only,
                ev_ids.as_deref(),
            )?
        }
    };

    let first_seq: Option<i64> = conn.query_row(
        "SELECT MIN(sequence) FROM journal_items INDEXED BY journal_items_visible_position
         WHERE session_id=? AND epoch=? AND hidden=0",
        params![session, epoch],
        |r| r.get(0),
    )?;
    let complete = end.is_none()
        && match first_seq {
            None => true,
            Some(f) => start.is_some_and(|st| st <= f),
        };
    let mut submissions = Vec::with_capacity(kept.len());
    let mut read_send_stmt = conn.prepare_cached(
        "SELECT payload_json FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND message_id=? AND current=1",
    )?;
    for s in kept {
        let raw: Option<String> = read_send_stmt
            .query_row(params![session, epoch, s.message_id], |r| r.get(0))
            .optional()?;
        let Some(pj) = raw else {
            return Err(ReadError::Message(
                "journal send left between its selector and payload reads".to_owned(),
            ));
        };
        submissions.push(parse_json_str(&pj)?);
    }

    Ok(json!({
        "kind": "operation-window",
        "window": {
            "snapshot": {
                "sessionId": session,
                "cursor": context_head(conn, session, epoch)?,
                "items": items,
                "submissions": submissions,
            },
            "complete": complete,
        }
    }))
}

fn observed_since_position(
    conn: &Connection,
    session: &str,
    epoch: &str,
    since: i64,
) -> Result<i64, ReadError> {
    let mut before = (MAX_SAFE_INT, 0i64, 0i64);
    let mut stmt = conn.prepare_cached(
        "SELECT sequence, sequence_index, ordinal, payload_json FROM journal_items
         INDEXED BY journal_items_status_turn WHERE session_id=? AND epoch=? AND hidden=0
           AND turn_id IS NOT NULL AND root=1 AND (sequence, sequence_index, ordinal) < (?, ?, ?)
         ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 64",
    )?;
    loop {
        let mut rows = stmt.query(params![session, epoch, before.0, before.1, before.2])?;
        let mut count = 0usize;
        while let Some(r) = rows.next()? {
            before = (r.get(0)?, r.get(1)?, r.get(2)?);
            let pj = r.get::<_, String>(3)?;
            count += 1;
            let turn = decode_hydrated_item(conn, session, epoch, &pj)?;
            if turn["observedAt"].as_i64().unwrap_or(0) < since {
                return Ok(turn["sequence"].as_i64().unwrap_or(0));
            }
        }
        if count < 64 {
            return Ok(0);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn read_operation_window_items(
    conn: &Connection,
    session: &str,
    epoch: &str,
    start: i64,
    end: Option<i64>,
    without_tool_output: bool,
    turn_shape: bool,
    indexed_only: bool,
    submission_item_ids: Option<&[String]>,
) -> Result<Vec<Value>, ReadError> {
    let end_bound = end.unwrap_or(MAX_SAFE_INT);
    let range_p = || -> Vec<rusqlite::types::Value> {
        vec![
            session.to_owned().into(),
            epoch.to_owned().into(),
            start.into(),
            end_bound.into(),
        ]
    };
    if indexed_only {
        let mut p = range_p();
        p.push(INDEXED_ONLY_ROW_CAP.into());
        let over: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM journal_items INDEXED BY journal_items_visible_position
                 WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=? AND sequence<? LIMIT 1 OFFSET ?",
                rusqlite::params_from_iter(p),
                |r| r.get(0),
            )
            .optional()?;
        if over.is_some() {
            return Err(ReadError::Message(
                "journal window needs the whole conversation".to_owned(),
            ));
        }
    }

    let without_tool_sql = "CASE WHEN kind='tool-call' AND json_valid(payload_json)
      AND json_extract(payload_json,'$.body.name') IS NOT 'Diff'
      THEN json_remove(json_replace(payload_json,'$.body.output.head','','$.body.output.truncated',json('true')),
        '$.body.output.stored')
      ELSE payload_json END";
    let projected = if without_tool_output {
        without_tool_sql
    } else {
        "payload_json"
    };
    let turn_shape_sql = "AND (kind IN ('message','turn','status') OR turn_scope_kind='unknown')";
    let evidence_from = format!(
        "FROM (
           SELECT rowid AS evidence_rowid FROM journal_items INDEXED BY journal_items_status_turn
           WHERE session_id=? AND epoch=? AND hidden=0 AND turn_id IS NOT NULL AND root=1 AND sequence>=? AND sequence<?
           UNION ALL
           SELECT journal_items.rowid FROM json_each(?) opener
           CROSS JOIN journal_items ON item_id=opener.value
           WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=? AND sequence<? {turn_shape_sql}
             AND (turn_id IS NULL OR journal_items.root<>1)
         ) CROSS JOIN journal_items ON journal_items.rowid=evidence_rowid"
    );
    let candidate_from = if submission_item_ids.is_some() {
        evidence_from
    } else {
        format!(
            "FROM journal_items INDEXED BY journal_items_visible_position
             WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>=? AND sequence<? {}",
            if turn_shape { turn_shape_sql } else { "" }
        )
    };
    let cand_params = || -> Vec<rusqlite::types::Value> {
        if let Some(ids) = submission_item_ids {
            let mut p = range_p();
            p.push(
                serde_json::to_string(ids)
                    .unwrap_or_else(|_| "[]".to_owned())
                    .into(),
            );
            p.extend(range_p());
            p
        } else {
            range_p()
        }
    };

    let restored_sql = "CAST(COALESCE(
      json_extract(payload_json,'$.body.output.byteLength'),
      json_extract(payload_json,'$.body.patch.byteLength'),
      CASE WHEN json_type(payload_json,'$.body.output.stored') IS NOT NULL
        THEN octet_length(CAST(output_blob AS BLOB)) END,
      0) AS INTEGER)";
    let sized_sql = format!(
        "SELECT {}item_id, octet_length(payload_json) AS bytes, kind IN ('tool-call','diff') AS cuttable,
           CASE WHEN octet_length(output_blob) IS NOT NULL
             AND (json_type({projected},'$.body.output.stored') IS NOT NULL
               OR json_type({projected},'$.body.patch.stored') IS NOT NULL)
             THEN {restored_sql} END AS restored
         {candidate_from} {}",
        if submission_item_ids.is_some() {
            "CAST(journal_items.rowid AS TEXT) AS evidence_id,"
        } else {
            ""
        },
        if submission_item_ids.is_some() {
            "ORDER BY sequence,sequence_index,ordinal"
        } else {
            ""
        }
    );
    struct RowSize {
        item_id: String,
        bytes: usize,
        restored: usize,
        cuttable: bool,
        diff: bool,
    }
    let mut evidence_ids: Vec<String> = Vec::new();
    let mut sizes: Vec<RowSize> = Vec::new();
    {
        let mut stmt = conn.prepare_cached(&sized_sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(cand_params()))?;
        while let Some(r) = rows.next()? {
            let base = if submission_item_ids.is_some() {
                evidence_ids.push(r.get::<_, String>(0)?);
                1
            } else {
                0
            };
            let item_id: String = r.get(base)?;
            let bytes = r.get::<_, i64>(base + 1)?.max(0) as usize;
            let cuttable = r.get::<_, i64>(base + 2)? != 0;
            let restored = r.get::<_, Option<i64>>(base + 3)?.unwrap_or(0).max(0) as usize;
            sizes.push(RowSize {
                item_id,
                bytes: bytes + restored,
                restored,
                cuttable,
                diff: false,
            });
        }
    }

    let mut total: usize = sizes.iter().map(|s| s.bytes).sum();
    let large_indices: Vec<usize> = sizes
        .iter()
        .enumerate()
        .filter(|(_, s)| s.cuttable && s.bytes > CUT_ROW_BYTES)
        .map(|(i, _)| i)
        .collect();
    if total > WINDOW_BYTES && !large_indices.is_empty() {
        let large_ids: Vec<&str> = large_indices
            .iter()
            .map(|&i| sizes[i].item_id.as_str())
            .collect();
        let ljson = serde_json::to_string(&large_ids).unwrap_or_else(|_| "[]".to_owned());
        let sql = format!(
            "SELECT item_id, octet_length({projected}) AS bytes,
              CASE WHEN kind='tool-call' AND json_valid(payload_json)
                AND json_extract(payload_json,'$.body.name') IS 'Diff' THEN 1 ELSE 0 END AS diff
             FROM journal_items WHERE session_id=? AND epoch=?
               AND item_id IN (SELECT value FROM json_each(?))"
        );
        let mut measured: HashMap<String, (usize, bool)> = HashMap::new();
        let mut stmt = conn.prepare_cached(&sql)?;
        let mut rows = stmt.query(params![session, epoch, ljson])?;
        while let Some(r) = rows.next()? {
            measured.insert(
                r.get(0)?,
                (
                    r.get::<_, i64>(1)?.max(0) as usize,
                    r.get::<_, i64>(2)? != 0,
                ),
            );
        }
        for &i in &large_indices {
            if let Some(&(b, d)) = measured.get(&sizes[i].item_id) {
                let bytes = b + sizes[i].restored;
                total = total + bytes - sizes[i].bytes;
                sizes[i].bytes = bytes;
                sizes[i].diff = d;
            }
        }
    }

    if total > WINDOW_BYTES && without_tool_output {
        let large_id_set: HashSet<&str> = large_indices
            .iter()
            .map(|&i| sizes[i].item_id.as_str())
            .collect();
        let ljson = serde_json::to_string(&large_id_set.iter().copied().collect::<Vec<_>>())
            .unwrap_or_else(|_| "[]".to_owned());
        let (rows_from, mut p) = if submission_item_ids.is_some() {
            (
                "FROM json_each(?) evidence CROSS JOIN journal_items ON journal_items.rowid=evidence.value",
                vec![serde_json::to_string(&evidence_ids).unwrap_or_else(|_| "[]".to_owned()).into()],
            )
        } else {
            (candidate_from.as_str(), cand_params())
        };
        let sql = format!(
            "SELECT SUM(CASE WHEN item_id NOT IN (SELECT value FROM json_each(?))
              THEN octet_length({projected}) END) {rows_from}"
        );
        let mut full_p = vec![ljson.into()];
        full_p.append(&mut p);
        let small_sum: i64 = conn
            .query_row(&sql, rusqlite::params_from_iter(full_p), |r| {
                r.get::<_, Option<i64>>(0)
            })?
            .unwrap_or(0);
        let large_sum: usize = sizes
            .iter()
            .map(|s| {
                if large_id_set.contains(s.item_id.as_str()) {
                    s.bytes
                } else {
                    s.restored
                }
            })
            .sum();
        total = small_sum.max(0) as usize + large_sum;
    }

    let unstored_proj =
        format!("json_remove({projected},'$.body.output.stored','$.body.patch.stored')");
    let shortened_expr = shortened_json_sql(&unstored_proj, JOURNAL_READER_REPLY_BYTE_LIMIT);
    let cut_size_sql = format!(
        "SELECT octet_length(COALESCE({shortened_expr},
           CASE WHEN octet_length(output_blob) IS NOT NULL THEN {unstored_proj} END)) AS bytes
         FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?"
    );
    let mut sorted_large = large_indices;
    sorted_large.sort_by(|&a, &b| {
        sizes[a]
            .diff
            .cmp(&sizes[b].diff)
            .then_with(|| sizes[b].bytes.cmp(&sizes[a].bytes))
    });
    let mut cut = Vec::new();
    let mut cut_stmt = conn.prepare_cached(&cut_size_sql)?;
    for i in sorted_large {
        if sizes[i].bytes > WINDOW_BYTES || (total > WINDOW_BYTES && sizes[i].bytes > CUT_ROW_BYTES)
        {
            cut.push(sizes[i].item_id.clone());
            let shortened: Option<i64> =
                cut_stmt.query_row(params![session, epoch, sizes[i].item_id], |r| r.get(0))?;
            if let Some(sh) = shortened {
                let sh_u = sh.max(0) as usize;
                total = total.saturating_sub(sizes[i].bytes.saturating_sub(sh_u));
                sizes[i].bytes = sh_u;
            }
        }
    }
    if total > JOURNAL_READER_REPLY_BYTE_LIMIT {
        return Err(ReadError::Message(format!(
            "journal operation window ({total} bytes after cutting) exceeds {JOURNAL_READER_REPLY_BYTE_LIMIT} bytes"
        )));
    }

    let value_sql = if cut.is_empty() {
        projected.to_owned()
    } else {
        format!(
            "CASE WHEN item_id IN (SELECT value FROM json_each(?))
               THEN COALESCE({shortened_expr}, CASE WHEN octet_length(output_blob) IS NOT NULL THEN {unstored_proj} END, {projected})
               ELSE {projected} END"
        )
    };
    let (rows_from, row_params, extra_col, tail_order) = if submission_item_ids.is_some() {
        (
            "FROM json_each(?) evidence CROSS JOIN journal_items ON journal_items.rowid=evidence.value",
            vec![serde_json::to_string(&evidence_ids).unwrap_or_else(|_| "[]".to_owned()).into()],
            ", evidence.key AS position",
            "",
        )
    } else {
        (
            candidate_from.as_str(),
            cand_params(),
            "",
            "ORDER BY sequence,sequence_index,ordinal",
        )
    };
    let final_sql =
        format!("SELECT {value_sql} AS payload_json{extra_col} {rows_from} {tail_order}");
    let mut final_params: Vec<rusqlite::types::Value> = Vec::new();
    if !cut.is_empty() {
        final_params.push(
            serde_json::to_string(&cut)
                .unwrap_or_else(|_| "[]".to_owned())
                .into(),
        );
    }
    final_params.extend(row_params);

    let mut stmt = conn.prepare_cached(&final_sql)?;
    let mut rows = stmt.query(rusqlite::params_from_iter(final_params))?;
    if submission_item_ids.is_some() {
        let mut by_pos: Vec<(usize, Value)> = Vec::new();
        while let Some(r) = rows.next()? {
            let pj = r.get::<_, String>(0)?;
            let pos = r.get::<_, i64>(1)?.max(0) as usize;
            by_pos.push((pos, decode_hydrated_item(conn, session, epoch, &pj)?));
        }
        by_pos.sort_by_key(|(pos, _)| *pos);
        Ok(by_pos.into_iter().map(|(_, v)| v).collect())
    } else {
        let mut items = Vec::new();
        while let Some(r) = rows.next()? {
            let pj = r.get::<_, String>(0)?;
            items.push(decode_hydrated_item(conn, session, epoch, &pj)?);
        }
        Ok(items)
    }
}
