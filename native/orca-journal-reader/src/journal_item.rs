use crate::ipc::ReadError;
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension, Row};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::Read;

pub const AGENT_SESSION_ITEM_WIRE_VERSION: i64 = 1;
pub const JOURNAL_COMPRESSED_WIRE_VERSION: i64 = -1;
pub const JOURNAL_READER_REPLY_BYTE_LIMIT: usize = 64 * 1024 * 1024;
pub const HISTORY_PAGE_CONTENT_BUDGET_BYTES: usize = 2 * 1024 * 1024 - 64 * 1024;
pub const JOURNAL_ITEM_DETAIL_MAX_BYTES: usize = 4 * 1024 * 1024 - 64 * 1024;
pub const AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES: usize = 16 * 1024;
pub const ITEMS_BY_KIND_PAGE_JSON_BUDGET: usize = 2 * 1024 * 1024;
const SHORTENED_HEAD_CHARS: usize = 16 * 1024;
const MAX_JOURNAL_KEY_COMPONENT_CHARS: usize = 1024;
const BOT_ITEM_OWNER_ID_MAX_LENGTH: usize = 200;
const CONVERSATION_NAME_MAX_LENGTH: usize = 200;
const STOP_NOTE_CANCELLATION_REQUESTED: &str = "Cancellation requested.";

pub fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn context_epoch(epoch: &str, boundary: i64) -> String {
    if boundary <= 1 {
        return epoch.to_owned();
    }
    let input = json!([epoch, boundary]).to_string();
    format!("context-v1:{}", sha256_hex(input.as_bytes()))
}

pub fn canonical_item_id(
    conn: &Connection,
    session: &str,
    epoch: &str,
    item: &str,
) -> rusqlite::Result<String> {
    conn.query_row(
        "SELECT item_id FROM journal_item_aliases
         WHERE session_id=?1 AND epoch=?2 AND provider_item_id=?3",
        params![session, epoch, item],
        |row| row.get(0),
    )
    .optional()
    .map(|alias| alias.unwrap_or_else(|| item.to_owned()))
}

pub fn encode_uri_component(value: &str) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(char::from(byte));
        } else {
            let _ = write!(&mut out, "%{byte:02X}");
        }
    }
    out
}

pub fn decode_uri_component(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn fnv1a32_utf16(value: &str, seed: u32) -> u32 {
    let mut hash = seed;
    for unit in value.encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

fn is_bounded_component_repr(value: &str) -> bool {
    let Some(idx) = value.find("~orca-oversized~") else {
        return false;
    };
    let head = &value[..idx];
    if head.encode_utf16().count() > 40 {
        return false;
    }
    let rest = &value[idx + "~orca-oversized~".len()..];
    let Some((len_str, hex_str)) = rest.split_once('~') else {
        return false;
    };
    !len_str.is_empty()
        && !len_str.starts_with('0')
        && len_str.bytes().all(|b| b.is_ascii_digit())
        && hex_str.len() == 16
        && hex_str
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn bound_journal_key_component(value: &str) -> String {
    let utf16_len = value.encode_utf16().count();
    if utf16_len <= MAX_JOURNAL_KEY_COMPONENT_CHARS {
        return value.to_owned();
    }
    let h1 = fnv1a32_utf16(value, 0x811c_9dc5);
    let h2 = fnv1a32_utf16(value, 0x0100_0193);
    let mut head = String::new();
    let mut units = 0;
    for ch in value.chars() {
        let need = ch.len_utf16();
        if units + need > 40 {
            break;
        }
        head.push(ch);
        units += need;
    }
    format!("{head}~orca-oversized~{utf16_len}~{h1:08x}{h2:08x}")
}

fn encode_key_part(value: &str) -> String {
    let bounded = bound_journal_key_component(value);
    let encoded = encode_uri_component(&bounded);
    if bounded == value && is_bounded_component_repr(value) {
        format!("%FF{encoded}")
    } else {
        encoded
    }
}

pub fn submission_key(client_message_id: &str) -> String {
    format!("orca:{}", encode_key_part(client_message_id))
}

#[allow(dead_code)]
pub fn command_turn_item_id(client_message_id: &str) -> String {
    submission_key(&format!("command-turn:{client_message_id}"))
}

pub fn claude_background_task_prefix() -> String {
    submission_key("claude-background-task:")
}

pub fn legacy_item_key(agent: &str, session_id: &str, record_id: &str) -> String {
    format!(
        "legacy:{}:{}:{}",
        encode_key_part(agent),
        encode_key_part(session_id),
        encode_key_part(record_id)
    )
}

pub enum ParsedItemKey {
    Orca {
        client_message_id: String,
    },
    Codex {
        thread_id: String,
        turn_id: String,
        ordinal: u64,
    },
    Claude {
        session_id: String,
        uuid: String,
    },
    Legacy {
        agent: String,
        session_id: String,
        record_id: String,
    },
}

pub fn parse_item_key(key: &str) -> Option<ParsedItemKey> {
    let mut parts = Vec::new();
    for raw in key.split(':') {
        let (tagged, rest) = if let Some(stripped) = raw.strip_prefix("%FF") {
            (true, stripped)
        } else {
            (false, raw)
        };
        let decoded = decode_uri_component(rest)?;
        if tagged && !is_bounded_component_repr(&decoded) {
            return None;
        }
        parts.push(decoded);
    }
    let provider = parts.first()?.as_str();
    match (provider, parts.len() - 1) {
        ("orca", 1) => Some(ParsedItemKey::Orca {
            client_message_id: parts[1].clone(),
        }),
        ("claude", 2) => Some(ParsedItemKey::Claude {
            session_id: parts[1].clone(),
            uuid: parts[2].clone(),
        }),
        ("codex", 3) => {
            let ordinal: u64 = parts[3].parse().ok()?;
            Some(ParsedItemKey::Codex {
                thread_id: parts[1].clone(),
                turn_id: parts[2].clone(),
                ordinal,
            })
        }
        ("legacy", 3) => Some(ParsedItemKey::Legacy {
            agent: parts[1].clone(),
            session_id: parts[2].clone(),
            record_id: parts[3].clone(),
        }),
        _ => None,
    }
}

pub fn claude_prompt_uuid_for_submission(session_id: &str, submission_item_key: &str) -> String {
    let identity = json!(["orca-claude:prompt", session_id, submission_item_key]).to_string();
    let hash = Sha256::digest(identity.as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&hash[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

pub fn provider_key_part(value: &str) -> String {
    let mut encoded = encode_uri_component(value);
    if encoded.len() > 256 {
        let digest = sha256_hex(value.as_bytes());
        encoded.truncate(231);
        encoded.push('#');
        encoded.push_str(&digest[..24]);
    }
    encoded
}

pub fn canonicalize_json(value: &Value) -> String {
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {
            serde_json::to_string(value).unwrap_or_else(|_| "null".to_owned())
        }
        Value::Array(items) => {
            let inner: Vec<String> = items.iter().map(canonicalize_json).collect();
            format!("[{}]", inner.join(","))
        }
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by_key(|(a, _)| *a);
            let inner: Vec<String> = entries
                .into_iter()
                .map(|(k, v)| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(k).unwrap_or_default(),
                        canonicalize_json(v)
                    )
                })
                .collect();
            format!("{{{}}}", inner.join(","))
        }
    }
}

pub fn send_body_fingerprint(session_id: &str, body: &Value) -> String {
    let payload_body = if body["kind"].as_str() == Some("message") {
        let mut obj = body.as_object().cloned().unwrap_or_default();
        for strip in [
            "from",
            "typedBy",
            "origin",
            "asker",
            "connectorConversation",
            "leaveEligible",
            "connectorDelivery",
            "connectorClaim",
            "carriedCards",
            "carriedAskers",
            "memorySource",
            "triggeredBy",
            "automationRun",
            "itemOwner",
        ] {
            obj.remove(strip);
        }
        Value::Object(obj)
    } else {
        body.clone()
    };
    let input = json!({
        "method": "agentSession.send",
        "sessionId": session_id,
        "fields": { "body": payload_body }
    });
    sha256_hex(canonicalize_json(&input).as_bytes())
}

pub fn shortened_json_sql(json_expr: &str, max_bytes: usize) -> String {
    let cut = |payload: &str| {
        format!(
            "WHEN json_type({json_expr},'{payload}.head')='text'
    THEN json_set({json_expr},'{payload}.head',
      substr(json_extract({json_expr},'{payload}.head'),1,{SHORTENED_HEAD_CHARS}),
      '{payload}.truncated',json('true'))"
        )
    };
    format!(
        "(SELECT CASE WHEN octet_length(shortened)<={max_bytes} THEN shortened END
    FROM (SELECT CASE {} {} END AS shortened LIMIT 1))",
        cut("$.body.output"),
        cut("$.body.patch")
    )
}

pub fn bounded_stored_json_sql(
    expression: &str,
    alias: &str,
    bytes_expr: Option<&str>,
    shorten_column: Option<&str>,
) -> String {
    let default_bytes = format!("octet_length({expression})");
    let bytes = bytes_expr.unwrap_or(&default_bytes);
    let value = if let Some(col) = shorten_column {
        let half = JOURNAL_READER_REPLY_BYTE_LIMIT / 2;
        let shortened = shortened_json_sql(col, half);
        format!(
            "CASE WHEN {bytes}<={half} THEN {expression}
      ELSE COALESCE({shortened},
        CASE WHEN {bytes}<={JOURNAL_READER_REPLY_BYTE_LIMIT} THEN {expression} END) END"
        )
    } else {
        format!("CASE WHEN {bytes}<={JOURNAL_READER_REPLY_BYTE_LIMIT} THEN {expression} END")
    };
    format!("{value} AS {alias}, {bytes} AS {alias}_bytes")
}

pub fn bounded_stored_json_from_row(row: &Row<'_>, alias: &str) -> Result<String, ReadError> {
    let bytes_col = format!("{alias}_bytes");
    let bytes = match row.get_ref(bytes_col.as_str())? {
        ValueRef::Integer(i) => Some(i as usize),
        ValueRef::Real(f) => Some(f as usize),
        _ => None,
    };
    let text = match row.get_ref(alias)? {
        ValueRef::Text(b) => Some(String::from_utf8_lossy(b).into_owned()),
        _ => None,
    };
    if let (Some(b), None) = (bytes, &text) {
        if b > JOURNAL_READER_REPLY_BYTE_LIMIT {
            return Err(ReadError::Message(format!(
                "journal stored item ({b} bytes) exceeds {JOURNAL_READER_REPLY_BYTE_LIMIT} bytes"
            )));
        }
    }
    text.ok_or_else(|| ReadError::Message(format!("missing stored JSON column `{alias}`")))
}

fn is_cf_stripped(ch: char) -> bool {
    if ch == '\u{200C}' || ch == '\u{200D}' {
        return false;
    }
    matches!(
        ch as u32,
        0x00AD
            | 0x0600..=0x0605
            | 0x061C
            | 0x06DD
            | 0x070F
            | 0x0890..=0x0891
            | 0x08E2
            | 0x180E
            | 0x200B
            | 0x200E..=0x200F
            | 0x202A..=0x202E
            | 0x2060..=0x2064
            | 0x2066..=0x206F
            | 0xFEFF
            | 0xFFF9..=0xFFFB
            | 0x110BD
            | 0x110CD
            | 0x13430..=0x1343F
            | 0x1BCA0..=0x1BCA3
            | 0x1D173..=0x1D17A
            | 0xE0001
            | 0xE0020..=0xE007F
    )
}

pub fn normalize_conversation_name(value: &Value) -> Option<String> {
    let raw = value.as_str()?;
    let mut collapsed = String::with_capacity(raw.len());
    let mut in_space = false;
    for ch in raw.chars() {
        if ch == '\u{FFFD}' {
            // Note: Rust strings cannot contain lone UTF-16 surrogates.
            collapsed.push(ch);
            in_space = false;
            continue;
        }
        let is_unrenderable = ch.is_whitespace() || ch.is_control() || is_cf_stripped(ch);
        if is_unrenderable {
            if !in_space && !collapsed.is_empty() {
                collapsed.push(' ');
            }
            in_space = true;
        } else {
            collapsed.push(ch);
            in_space = false;
        }
    }
    let trimmed = collapsed.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .all(|c| c.is_whitespace() || c == '\u{200C}' || c == '\u{200D}')
    {
        return None;
    }
    if trimmed.encode_utf16().count() <= CONVERSATION_NAME_MAX_LENGTH {
        return Some(trimmed.to_owned());
    }
    let mut out = String::new();
    let mut units = 0;
    for ch in trimmed.chars() {
        let need = ch.len_utf16();
        if units + need > CONVERSATION_NAME_MAX_LENGTH {
            break;
        }
        out.push(ch);
        units += need;
    }
    let final_str =
        out.trim_end_matches(|c: char| c.is_whitespace() || c == '\u{200C}' || c == '\u{200D}');
    if final_str.is_empty() {
        None
    } else {
        Some(final_str.to_owned())
    }
}

pub fn read_bot_item_owner(value: &Value) -> Option<Value> {
    let obj = value.as_object()?;
    let bot_id = obj.get("botId")?.as_str()?.trim();
    if bot_id.is_empty() || bot_id.encode_utf16().count() > BOT_ITEM_OWNER_ID_MAX_LENGTH {
        return None;
    }
    let name = normalize_conversation_name(obj.get("name")?)?;
    Some(json!({ "botId": bot_id, "name": name }))
}

fn parse_stored_owner_json(owner_json: Option<&str>) -> Option<Value> {
    let raw = owner_json.filter(|s| !s.is_empty())?;
    let parsed: Value = serde_json::from_str(raw).ok()?;
    read_bot_item_owner(&parsed)
}

fn is_bot_item_mail_source(from: &Value) -> bool {
    let Some(orch) = from.get("orchestration") else {
        return false;
    };
    if orch.get("message").and_then(Value::as_str) != Some("mail-notice") {
        return false;
    }
    let Some(msgs) = orch.get("messages").and_then(Value::as_array) else {
        return false;
    };
    !msgs.is_empty()
        && msgs
            .iter()
            .all(|e| e.get("from").and_then(Value::as_str) == Some("bot-item-mail"))
}

pub fn hydrate_message_body_owner_val(mut body: Value, owner_json: Option<&str>) -> Value {
    let Some(owner) = parse_stored_owner_json(owner_json) else {
        return body;
    };
    if let Some(obj) = body.as_object_mut() {
        let is_bot_mail = obj.get("from").is_some_and(is_bot_item_mail_source);
        if is_bot_mail {
            if let Some(orch) = obj
                .get_mut("from")
                .and_then(|f| f.get_mut("orchestration"))
                .and_then(Value::as_object_mut)
            {
                if orch.get("message").and_then(Value::as_str) == Some("mail-notice") {
                    orch.insert("itemOwner".to_owned(), owner);
                    return body;
                }
            }
        }
        obj.insert("itemOwner".to_owned(), owner);
    }
    body
}

pub fn hydrate_item_owner(mut item: Value, owner_json: Option<&str>) -> Value {
    let Some(owner) = parse_stored_owner_json(owner_json) else {
        return item;
    };
    let kind = item["body"]["kind"].as_str().map(str::to_owned);
    match kind.as_deref() {
        Some("bot-item-note") => {
            if let Some(body) = item.get_mut("body").and_then(Value::as_object_mut) {
                body.insert("owner".to_owned(), owner);
            }
            item
        }
        Some("message") => {
            if let Some(body) = item.get_mut("body").map(Value::take) {
                item["body"] = hydrate_message_body_owner_val(body, owner_json);
            }
            item
        }
        _ => item,
    }
}

pub fn hydrate_queue_card_owner(mut card: Value, owner_json: Option<&str>) -> Value {
    let Some(owner) = parse_stored_owner_json(owner_json) else {
        return card;
    };
    let from = &card["body"]["from"];
    let has_mail_owner =
        is_bot_item_mail_source(from) && from["orchestration"]["itemOwner"].is_object();
    let has_body_owner = card["body"]["itemOwner"].is_object();
    if has_mail_owner || has_body_owner {
        return card;
    }
    if let Some(body) = card.get_mut("body").map(Value::take) {
        let mut hydrated = body;
        if let Some(obj) = hydrated.as_object_mut() {
            if obj.get("from").is_some_and(is_bot_item_mail_source)
                && obj["from"]["orchestration"]["message"].as_str() == Some("mail-notice")
            {
                if let Some(orch) = obj["from"]["orchestration"].as_object_mut() {
                    orch.insert("itemOwner".to_owned(), owner);
                }
            } else {
                obj.insert("itemOwner".to_owned(), owner);
            }
        }
        card["body"] = hydrated;
    }
    card
}

pub fn hydrated_item_owner_wire_bytes(item: &Value, owner_json: Option<&str>) -> usize {
    let Some(raw) = owner_json.filter(|s| !s.is_empty()) else {
        return 0;
    };
    match item["body"]["kind"].as_str() {
        Some("bot-item-note") => raw.len() + 9,
        Some("message") => raw.len() + 13,
        _ => 0,
    }
}

pub fn has_stored_output(item: &Value) -> bool {
    let field = match item["body"]["kind"].as_str() {
        Some("tool-call") => "output",
        Some("diff") => "patch",
        _ => return false,
    };
    item["body"][field]["stored"]["truncated"].is_boolean()
}

pub fn journal_item_output_preview(mut item: Value) -> Value {
    let field = match item["body"]["kind"].as_str() {
        Some("tool-call") => "output",
        Some("diff") => "patch",
        _ => return item,
    };
    let payload = &item["body"][field];
    if !payload["stored"]["truncated"].is_boolean() {
        return item;
    }
    let mut preview = json!({
        "head": payload["head"],
        "byteLength": payload["byteLength"],
    });
    if let Some(digest) = payload.get("digest") {
        preview["digest"] = digest.clone();
    }
    preview["truncated"] = json!(true);
    item["body"][field] = preview;
    item
}

pub fn stored_text_json_bytes(item: &Value) -> usize {
    let field = match item["body"]["kind"].as_str() {
        Some("tool-call") => "output",
        Some("diff") => "patch",
        _ => return 0,
    };
    let payload = &item["body"][field];
    if !payload["stored"]["truncated"].is_boolean() {
        return 0;
    }
    if let Some(n) = payload["stored"]["jsonBytes"].as_u64() {
        return n as usize;
    }
    payload["byteLength"].as_u64().unwrap_or(0) as usize * 6 + 2
}

pub fn text_tail_revision(
    conn: &Connection,
    session: &str,
    epoch: &str,
    item_id: &str,
) -> rusqlite::Result<i64> {
    if !crate::database_read::table_exists(conn, "journal_text_tail")? {
        return Ok(0);
    }
    conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) FROM journal_text_tail
         WHERE session_id=? AND epoch=? AND item_id=?",
        params![session, epoch, item_id],
        |row| row.get(0),
    )
}

pub fn hydrate_text_tail(
    conn: &Connection,
    session: &str,
    epoch: &str,
    mut item: Value,
) -> rusqlite::Result<Value> {
    let is_tail_text = matches!(item["body"]["kind"].as_str(), Some("message"))
        && matches!(
            item["body"]["role"].as_str(),
            Some("assistant" | "reasoning")
        )
        && item["body"]["blocks"]
            .as_array()
            .is_some_and(|b| b.len() == 1 && b[0]["type"] == "text" && b[0]["text"].is_string());
    if !is_tail_text || !crate::database_read::table_exists(conn, "journal_text_tail")? {
        return Ok(item);
    }
    let Some(item_id) = item["itemId"].as_str().map(str::to_owned) else {
        return Ok(item);
    };
    let revision = item["revision"].as_i64().unwrap_or(0);
    let mut stmt = conn.prepare_cached(
        "SELECT seq, text FROM journal_text_tail
         WHERE session_id=? AND epoch=? AND item_id=? AND seq>? ORDER BY seq",
    )?;
    let rows = stmt
        .query_map(params![session, epoch, item_id, revision], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if rows.is_empty() {
        return Ok(item);
    }
    let mut text = item["body"]["blocks"][0]["text"]
        .as_str()
        .unwrap_or("")
        .to_owned();
    let mut last_seq = revision;
    for (seq, chunk) in rows {
        last_seq = seq;
        text.push_str(&chunk);
    }
    item["revision"] = json!(last_seq);
    item["body"]["blocks"][0]["text"] = json!(text);
    Ok(item)
}

pub fn hydrate_stored_item_value(
    conn: &Connection,
    session: &str,
    epoch: &str,
    item: Value,
    blob: Option<&[u8]>,
    owner_json: Option<&str>,
) -> rusqlite::Result<Value> {
    let owned = hydrate_item_owner(item, owner_json);
    if !has_stored_output(&owned) {
        return hydrate_text_tail(conn, session, epoch, owned);
    }
    let held_owned;
    let blob_slice = match blob {
        Some(b) => Some(b),
        None => {
            let item_id = owned["itemId"].as_str().unwrap_or("");
            let revision = owned["revision"].as_i64().unwrap_or(0);
            held_owned = conn
                .query_row(
                    "SELECT output_blob FROM journal_items
                     WHERE session_id=? AND epoch=? AND item_id=? AND revision=?",
                    params![session, epoch, item_id, revision],
                    |row| row.get::<_, Option<Vec<u8>>>(0),
                )
                .optional()?
                .flatten();
            held_owned.as_deref()
        }
    };
    Ok(hydrate_item_output(owned, blob_slice))
}

pub fn read_stored_item(
    conn: &Connection,
    session: &str,
    epoch: &str,
    json_str: &str,
    blob: Option<&[u8]>,
    owner_json: Option<&str>,
) -> Result<Value, ReadError> {
    let item: Value =
        serde_json::from_str(json_str).map_err(|e| ReadError::Message(e.to_string()))?;
    Ok(hydrate_stored_item_value(
        conn, session, epoch, item, blob, owner_json,
    )?)
}

pub fn hydrate_item_output(mut item: Value, blob: Option<&[u8]>) -> Value {
    let field = match item["body"]["kind"].as_str() {
        Some("tool-call") => "output",
        Some("diff") => "patch",
        _ => return item,
    };
    let payload = &item["body"][field];
    let Some(stored_truncated) = payload["stored"]["truncated"].as_bool() else {
        return item;
    };
    let byte_length = payload["byteLength"].as_u64().unwrap_or(0);
    let Some(blob) = blob.filter(|b| b.len() >= 2 && b[0] == 1) else {
        return item;
    };
    let Some(limit) = byte_length.checked_mul(6).and_then(|v| v.checked_add(64)) else {
        return item;
    };
    let Ok(mut decoder) = zstd::stream::read::Decoder::new(&blob[1..]) else {
        return item;
    };
    let mut json = Vec::new();
    if decoder
        .by_ref()
        .take(limit + 1)
        .read_to_end(&mut json)
        .is_err()
    {
        return item;
    }
    if json.len() as u64 > limit {
        return item;
    }
    let Ok(text) = serde_json::from_slice::<String>(&json) else {
        return item;
    };
    if !stored_truncated && text.len() as u64 != byte_length {
        return item;
    }
    let mut restored = json!({
        "head": text,
        "byteLength": payload["byteLength"],
    });
    if let Some(digest) = payload.get("digest") {
        restored["digest"] = digest.clone();
    }
    restored["truncated"] = json!(stored_truncated);
    item["body"][field] = restored;
    item
}

pub fn decompress_wire_blob(blob: &[u8], expected_bytes: usize) -> Option<String> {
    if blob.len() < 2 || blob[0] != 1 || expected_bytes == 0 {
        return None;
    }
    let limit = (expected_bytes + 64) as u64;
    let mut decoder = zstd::stream::read::Decoder::new(&blob[1..]).ok()?;
    let mut raw = Vec::new();
    decoder
        .by_ref()
        .take(limit + 1)
        .read_to_end(&mut raw)
        .ok()?;
    if raw.len() != expected_bytes {
        return None;
    }
    String::from_utf8(raw).ok()
}

pub fn json_bytes(value: &Value) -> usize {
    serde_json::to_vec(value).map_or(0, |v| v.len())
}

pub fn utf8_head(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

fn head_of_utf16(text: &str, utf16_limit: usize) -> String {
    let mut out = String::new();
    let mut units = 0;
    for ch in text.chars() {
        let need = ch.len_utf16();
        if units + need > utf16_limit {
            break;
        }
        out.push(ch);
        units += need;
    }
    out
}

fn is_identifier_key(key: &str) -> bool {
    key == "id" || key.ends_with("Id")
}

fn is_bounded_payload_obj(obj: &Map<String, Value>) -> bool {
    obj.get("head").is_some_and(Value::is_string)
        && obj.contains_key("byteLength")
        && obj.contains_key("truncated")
}

fn cut_to(value: &Value, length: usize, key: &str) -> Value {
    match value {
        Value::String(s) => {
            if s.encode_utf16().count() > length + 3 && !is_identifier_key(key) {
                Value::String(format!("{}…", head_of_utf16(s, length)))
            } else {
                value.clone()
            }
        }
        Value::Array(items) => Value::Array(items.iter().map(|v| cut_to(v, length, "")).collect()),
        Value::Object(obj) => {
            if is_bounded_payload_obj(obj) {
                let head = obj.get("head").and_then(Value::as_str).unwrap_or("");
                if head.encode_utf16().count() > length {
                    let mut next = obj.clone();
                    next.insert(
                        "head".to_owned(),
                        Value::String(head_of_utf16(head, length)),
                    );
                    next.insert("truncated".to_owned(), Value::Bool(true));
                    return Value::Object(next);
                }
                return value.clone();
            }
            let mut next = Map::with_capacity(obj.len());
            for (k, v) in obj {
                next.insert(k.clone(), cut_to(v, length, k));
            }
            Value::Object(next)
        }
        _ => value.clone(),
    }
}

fn longest_string_utf16_len(value: &Value) -> usize {
    match value {
        Value::String(s) => s.encode_utf16().count(),
        Value::Array(items) => items
            .iter()
            .map(longest_string_utf16_len)
            .max()
            .unwrap_or(0),
        Value::Object(obj) => obj
            .values()
            .map(longest_string_utf16_len)
            .max()
            .unwrap_or(0),
        _ => 0,
    }
}

pub fn shorten_json_strings_to_fit(value: &Value, max_bytes: usize) -> Option<Value> {
    if json_bytes(value) <= max_bytes {
        return Some(value.clone());
    }
    const KEEP_AT_LEAST: usize = 64;
    if json_bytes(&cut_to(value, KEEP_AT_LEAST, "")) > max_bytes {
        return None;
    }
    let mut low = KEEP_AT_LEAST;
    let mut high = longest_string_utf16_len(value);
    while high - low > 1 {
        let middle = (low + high) / 2;
        if json_bytes(&cut_to(value, middle, "")) <= max_bytes {
            low = middle;
        } else {
            high = middle;
        }
    }
    Some(cut_to(value, low, ""))
}

fn bound_payload_json(payload: &Value, inline_head_bytes: usize) -> Value {
    let encoded = serde_json::to_string(payload).unwrap_or_else(|_| "null".to_owned());
    let byte_length = encoded.len();
    let digest = sha256_hex(encoded.as_bytes());
    if byte_length <= inline_head_bytes {
        payload.clone()
    } else {
        json!({
            "truncated": true,
            "byteLength": byte_length,
            "digest": digest,
            "head": utf8_head(&encoded, inline_head_bytes)
        })
    }
}

pub fn shortened_agent_journal_item(
    item: &Value,
    max_bytes: usize,
    bytes: Option<usize>,
) -> Option<Value> {
    let current_bytes = bytes.unwrap_or_else(|| json_bytes(item));
    if current_bytes <= max_bytes {
        return Some(item.clone());
    }
    let mut shell = item.clone();
    shell["body"] = Value::Null;
    shell["shortened"] = Value::Bool(true);
    let shell_overhead = json_bytes(&shell).saturating_sub(4);
    let budget = max_bytes.saturating_sub(shell_overhead);
    let mut body = shorten_json_strings_to_fit(&item["body"], budget);
    if body.is_none() && item["body"]["kind"].as_str() == Some("tool-call") {
        let mut preview_body = item["body"].clone();
        preview_body["input"] = bound_payload_json(
            &item["body"]["input"],
            AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES,
        );
        body = shorten_json_strings_to_fit(&preview_body, budget);
    }
    body.map(|b| {
        let mut next = item.clone();
        next["body"] = b;
        next["shortened"] = Value::Bool(true);
        next
    })
}

fn wire_payload(payload: &Value) -> Option<Value> {
    let head = payload["head"].as_str()?;
    if head.len() <= AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES {
        return None;
    }
    let mut next = payload.clone();
    next["head"] = Value::String(utf8_head(head, AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES));
    next["truncated"] = Value::Bool(true);
    Some(next)
}

pub fn agent_journal_item_for_wire(item: &Value) -> (Value, usize) {
    let mut sent = item.clone();
    match item["body"]["kind"].as_str() {
        Some("tool-call") if item["body"]["output"].is_object() => {
            if let Some(output) = wire_payload(&item["body"]["output"]) {
                sent["body"]["output"] = output;
                sent["shortened"] = Value::Bool(true);
            }
        }
        Some("diff") => {
            if let Some(patch) = wire_payload(&item["body"]["patch"]) {
                sent["body"]["patch"] = patch;
                sent["shortened"] = Value::Bool(true);
            }
        }
        _ => {}
    }
    let bytes = json_bytes(&sent);
    if let Some(fitted) =
        shortened_agent_journal_item(&sent, HISTORY_PAGE_CONTENT_BUDGET_BYTES, Some(bytes))
    {
        if fitted == sent {
            (sent, bytes)
        } else {
            let fitted_bytes = json_bytes(&fitted);
            (fitted, fitted_bytes)
        }
    } else {
        (sent, bytes)
    }
}

pub fn is_stop_note_item_id(item_id: &str) -> bool {
    matches!(
        parse_item_key(item_id),
        Some(ParsedItemKey::Orca { client_message_id }) if client_message_id.starts_with("stop:")
    )
}

pub fn project_stop_note_for_turn_state(item: Value, turn_state: Option<&str>) -> Value {
    if item["body"]["kind"].as_str() == Some("status")
        && item["body"]["failure"]["kind"].as_str() == Some("cancelUnconfirmed")
        && item["turnScope"]["kind"].as_str() == Some("turn")
        && item["itemId"].as_str().is_some_and(is_stop_note_item_id)
        && turn_state == Some("interrupted")
    {
        let mut next = item;
        next["body"] = json!({ "kind": "status", "text": STOP_NOTE_CANCELLATION_REQUESTED });
        next
    } else {
        item
    }
}

pub fn resolve_journal_domain_display(
    source: Value,
    wire_version: Option<i64>,
    saved: Option<&str>,
    turn_state: Option<&str>,
) -> Value {
    if wire_version == Some(JOURNAL_COMPRESSED_WIRE_VERSION) {
        return source;
    }
    if wire_version != Some(AGENT_SESSION_ITEM_WIRE_VERSION) {
        return project_stop_note_for_turn_state(source, turn_state);
    }
    if source["body"]["kind"].as_str() == Some("status")
        && source["body"]["failure"]["kind"].as_str() == Some("cancelUnconfirmed")
    {
        if let Some(raw) = saved {
            if let Ok(display) = serde_json::from_str::<Value>(raw) {
                if display["body"]["kind"].as_str() == Some("status")
                    && display["body"].get("failure").is_none()
                {
                    return display;
                }
            }
        }
    }
    source
}

pub fn read_journal_domain_stop_states(
    conn: &Connection,
    session: &str,
    epoch: &str,
    ids: &[String],
) -> rusqlite::Result<HashMap<String, String>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let ids_json = serde_json::to_string(ids).unwrap_or_else(|_| "[]".to_owned());
    let mut stmt = conn.prepare_cached(
        "SELECT item.turn_item_id FROM json_each(?1) wanted
         CROSS JOIN journal_items item WHERE item.session_id=?2 AND item.epoch=?3
           AND item.item_id=wanted.value AND item.wire_version IS NOT 1
           AND item.turn_item_id IS NOT NULL AND item.original_stop_note_json IS NOT NULL",
    )?;
    let turns: HashSet<String> = stmt
        .query_map(params![ids_json, session, epoch], |row| {
            row.get::<_, String>(0)
        })?
        .collect::<rusqlite::Result<_>>()?;
    if turns.is_empty() {
        return Ok(HashMap::new());
    }
    let turns_vec: Vec<String> = turns.into_iter().collect();
    let turns_json = serde_json::to_string(&turns_vec).unwrap_or_else(|_| "[]".to_owned());
    let mut state_stmt = conn.prepare_cached(
        "SELECT wanted.value AS turn_item_id,
           CASE json_extract(turn.payload_json,'$.body.kind')
             WHEN 'turn' THEN json_extract(turn.payload_json,'$.body.state')
             WHEN 'status' THEN json_extract(turn.payload_json,'$.body.turnLifecycle.state') END AS state
         FROM json_each(?1) wanted
         LEFT JOIN journal_item_aliases alias ON alias.session_id=?2 AND alias.epoch=?3
           AND alias.provider_item_id=wanted.value
         LEFT JOIN journal_items turn ON turn.session_id=?2 AND turn.epoch=?3
           AND turn.item_id=COALESCE(alias.item_id,wanted.value)",
    )?;
    let mut states = HashMap::new();
    let mut rows = state_stmt.query(params![turns_json, session, epoch])?;
    while let Some(row) = rows.next()? {
        if let (Some(id), Some(state)) = (
            row.get::<_, Option<String>>(0)?,
            row.get::<_, Option<String>>(1)?,
        ) {
            states.insert(id, state);
        }
    }
    Ok(states)
}

pub fn display_turn_state<'a>(
    item: &Value,
    states: &'a HashMap<String, String>,
) -> Option<&'a str> {
    if item["turnScope"]["kind"].as_str() == Some("turn") {
        item["turnScope"]["turnItemId"]
            .as_str()
            .and_then(|id| states.get(id).map(String::as_str))
    } else {
        None
    }
}

pub fn journal_domain_item_detail(
    item: &Value,
    payload_json: Option<&str>,
    displayed: Value,
) -> Option<Value> {
    let projected = &displayed != item;
    let bytes = if projected {
        json_bytes(&displayed)
    } else {
        payload_json.map_or_else(|| json_bytes(item), str::len)
    };
    if bytes > JOURNAL_ITEM_DETAIL_MAX_BYTES {
        shortened_agent_journal_item(&displayed, JOURNAL_ITEM_DETAIL_MAX_BYTES, Some(bytes))
    } else {
        Some(displayed)
    }
}
