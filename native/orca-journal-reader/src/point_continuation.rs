use crate::database_read::{req_i64, req_str, table_exists};
use crate::ipc::ReadError;
use crate::journal_item::{
    has_stored_output, hydrate_item_owner, hydrate_stored_item_value, journal_item_output_preview,
    json_bytes, read_stored_item, submission_key,
};
use crate::journal_rules::{
    is_command_turn_with, is_context_clear, is_root_item, parse_json_str, read_turn,
    slice_tail_utf16, slice_utf16,
};
use crate::point_items::{context_head, visible_item};
use rusqlite::{params, types::ValueRef, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::os::unix::fs::OpenOptionsExt;

const PAGE: usize = 256;
const SPILL_WRITE_BYTES: usize = 8 * 1024 * 1024;
const CONTINUED_ROW_BYTES: usize = 64 * 1024;
const CONTINUED_TEXT_BYTES: usize = 32 * 1024;
const EXCERPT_BYTES: usize = 8 * 1024;
const MAX_INLINE_STORED_JSON_BYTES: usize = CONTINUED_TEXT_BYTES * 6 + 2;
const MAX_CONTINUATION_EXCERPTS: usize = 16;
const ZSTD_WINDOW_LOG: u8 = 17;
const MAX_ZSTD_BLOCK_BYTES: usize = 1 << ZSTD_WINDOW_LOG;
const ZSTD_BLOCK_HEADER_BYTES: usize = 3;
const ZSTD_CHECKSUM_BYTES: usize = 4;
const STORED_OUTPUT_EXCERPT_READ_BYTES: i64 =
    (1 + 18 + ZSTD_BLOCK_HEADER_BYTES + MAX_ZSTD_BLOCK_BYTES + ZSTD_CHECKSUM_BYTES) as i64;
const EXCERPT_EDGE_CHARS: usize = 512;
const JSON_PREFIX_BYTES: usize = 1 + EXCERPT_EDGE_CHARS * 6;
const MAX_STORED_OUTPUT_EXCERPT_BLOB_BYTES: usize = 2 * 1024 * 1024;
const MAX_STORED_OUTPUT_EXCERPT_TOTAL_BLOB_BYTES: usize = 2 * 1024 * 1024;
const HISTORY_CHECK_FALLBACK_SCAN_LIMIT: i64 = 64;

const TEXT_WHITESPACE: &str = "\t\n\x0b\x0c\r \u{00a0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";

const EXPORT_CONTINUED_BRANCHES: &str = "WHEN octet_length(output)>32768 \
    THEN json_set(p,'$.body.output.head',\
      CAST(substr(CAST(output AS BLOB),1,8192) AS TEXT)||char(10)||'…'||char(10)||\
        CAST(substr(CAST(output AS BLOB),-8192) AS TEXT),\
      '$.body.output.continued',octet_length(output)) \
  WHEN octet_length(patch)>32768 \
    THEN json_set(p,'$.body.patch.head',\
      CAST(substr(CAST(patch AS BLOB),1,8192) AS TEXT)||char(10)||'…'||char(10)||\
        CAST(substr(CAST(patch AS BLOB),-8192) AS TEXT),\
      '$.body.patch.continued',octet_length(patch))";

const CLIP_TOOL_INPUT: &str = "WHEN json_extract(p,'$.body.kind')='tool-call' \
    AND octet_length(json_extract(p,'$.body.input'))>32768 \
  THEN json_set(p,'$.body.input',\
    CAST(substr(CAST(json_extract(p,'$.body.input') AS BLOB),1,8192) AS TEXT)||char(10)||'…'||char(10)||\
      CAST(substr(CAST(json_extract(p,'$.body.input') AS BLOB),-8192) AS TEXT))";

const CLIP_MESSAGE_BLOCKS: &str = "WHEN json_extract(p,'$.body.kind')='message' \
    AND json_type(p,'$.body.blocks')='array' \
    AND EXISTS(SELECT 1 FROM json_each(p,'$.body.blocks') \
      WHERE json_type(value,'$.text')='text' AND octet_length(json_extract(value,'$.text'))>32768) \
  THEN (SELECT json_set(p,'$.body.blocks',coalesce(json_group_array(json(block)),json('[]'))) \
    FROM (SELECT CASE \
      WHEN json_type(value,'$.text')='text' AND octet_length(json_extract(value,'$.text'))>32768 \
      THEN json_set(value,'$.text',\
        CAST(substr(CAST(json_extract(value,'$.text') AS BLOB),1,8192) AS TEXT)||char(10)||'…'||char(10)||\
          CAST(substr(CAST(json_extract(value,'$.text') AS BLOB),-8192) AS TEXT)) \
      ELSE json(value) \
    END AS block \
    FROM json_each(p,'$.body.blocks') \
    ORDER BY CAST(key AS INTEGER)))";

fn export_payload_sql(clip_bounded_fields: bool) -> String {
    if clip_bounded_fields {
        format!(
            "CASE WHEN octet_length(payload_json)<={CONTINUED_ROW_BYTES} THEN payload_json \
             ELSE (SELECT CASE {CLIP_TOOL_INPUT} {CLIP_MESSAGE_BLOCKS} ELSE p END \
               FROM (SELECT CASE {EXPORT_CONTINUED_BRANCHES} ELSE p END AS p \
                 FROM (SELECT payload_json AS p,\
                   json_extract(payload_json,'$.body.output.head') AS output,\
                   json_extract(payload_json,'$.body.patch.head') AS patch LIMIT 1) LIMIT 1)) END"
        )
    } else {
        format!(
            "CASE WHEN octet_length(payload_json)<={CONTINUED_ROW_BYTES} THEN payload_json \
             ELSE (SELECT CASE {EXPORT_CONTINUED_BRANCHES} ELSE p END \
               FROM (SELECT payload_json AS p,\
                 json_extract(payload_json,'$.body.output.head') AS output,\
                 json_extract(payload_json,'$.body.patch.head') AS patch LIMIT 1)) END"
        )
    }
}

const ITEM_CLIPPED_SQL: &str = "CASE WHEN octet_length(payload_json)>65536 \
  AND ((json_extract(payload_json,'$.body.kind')='tool-call' \
      AND octet_length(json_extract(payload_json,'$.body.input'))>32768) \
    OR (json_extract(payload_json,'$.body.kind')='message' \
      AND json_type(payload_json,'$.body.blocks')='array' \
      AND EXISTS(SELECT 1 FROM json_each(payload_json,'$.body.blocks') \
        WHERE json_type(value,'$.text')='text' AND octet_length(json_extract(value,'$.text'))>32768))) \
  THEN 1 ELSE 0 END";

const EXPORT_STORED_BLOB: &str = "CASE WHEN octet_length(output_blob) IS NULL THEN NULL \
  WHEN (json_extract(payload_json,'$.body.output.stored.truncated')=0 \
    AND json_extract(payload_json,'$.body.output.byteLength')>32768 \
    AND octet_length(payload_json)+COALESCE(json_extract(payload_json,'$.body.output.stored.jsonBytes'),json_extract(payload_json,'$.body.output.byteLength'))>73728) \
    OR json_extract(payload_json,'$.body.output.stored.jsonBytes')>196610 THEN NULL \
  WHEN (json_extract(payload_json,'$.body.patch.stored.truncated')=0 \
    AND json_extract(payload_json,'$.body.patch.byteLength')>32768 \
    AND octet_length(payload_json)+COALESCE(json_extract(payload_json,'$.body.patch.stored.jsonBytes'),json_extract(payload_json,'$.body.patch.byteLength'))>73728) \
    OR json_extract(payload_json,'$.body.patch.stored.jsonBytes')>196610 THEN NULL \
  ELSE output_blob END";

pub fn read_restart_cut(conn: &Connection, session: &str, epoch: &str) -> Result<Value, ReadError> {
    let cursor = context_head(conn, session, epoch)?;
    let mut found: Option<(Value, i64)> = None;
    let mut stmt = conn.prepare_cached(
        "SELECT payload_json, ordinal FROM journal_items INDEXED BY journal_items_turn_marker
         WHERE session_id=? AND epoch=? AND hidden=0 AND turn_marker=1
         ORDER BY sequence DESC, sequence_index DESC, ordinal DESC",
    )?;
    let mut rows = stmt.query(params![session, epoch])?;
    while let Some(row) = rows.next()? {
        let raw = row.get::<_, String>(0)?;
        let ordinal = row.get::<_, i64>(1)?;
        let item = read_stored_item(conn, session, epoch, &raw, None, None)?;
        if is_context_clear(&item["body"]) {
            break;
        }
        let turn_val = read_turn(&item["body"]);
        if let Some(turn) = turn_val {
            let is_cmd = is_command_turn_with(Some(turn), |id| {
                visible_item(conn, session, epoch, id)
                    .ok()
                    .flatten()
                    .map(|it| it["body"].clone())
            });
            if is_root_item(&item) && !is_cmd {
                found = Some((item, ordinal));
                break;
            }
        }
    }
    let Some((turn_item, found_ordinal)) = found else {
        return Ok(json!({
            "kind": "restart-cut",
            "cut": { "cursor": cursor, "turn": null, "movedOn": false, "recovered": [] }
        }));
    };
    let moved_on: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM journal_items INDEXED BY journal_items_user_message
         WHERE session_id=? AND epoch=? AND hidden=0 AND kind='message' AND message_role='user'
           AND root=1 AND subagent_row=0 AND ordinal>? LIMIT 1)",
        params![session, epoch, found_ordinal],
        |row| row.get(0),
    )?;
    let turn_item_id = turn_item["itemId"].as_str().unwrap_or("");
    let mut rec_stmt = conn.prepare_cached(
        "SELECT payload_json FROM journal_items INDEXED BY journal_items_stop_turn
         WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=?
           AND payload_json LIKE '%\"recovered\":true%'",
    )?;
    let mut rec_rows = rec_stmt.query(params![session, epoch, turn_item_id])?;
    let mut recovered = Vec::new();
    if turn_item["recovered"].as_bool() == Some(true) {
        recovered.push(turn_item.clone());
    }
    while let Some(row) = rec_rows.next()? {
        let raw = row.get::<_, String>(0)?;
        recovered.push(read_stored_item(conn, session, epoch, &raw, None, None)?);
    }
    Ok(json!({
        "kind": "restart-cut",
        "cut": { "cursor": cursor, "turn": turn_item, "movedOn": moved_on, "recovered": recovered }
    }))
}

pub fn read_continuation(
    conn: &Connection,
    session: &str,
    epoch: &str,
    kind: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    match kind {
        "continuation-context" => read_continuation_context(conn, session, epoch, operation),
        "continuation-excerpts" => read_continuation_excerpts(conn, session, epoch, operation),
        "continuation-spill" => spill_continuation(conn, session, epoch, &operation["spill"]),
        _ => Err(ReadError::Unsupported),
    }
}

fn read_continuation_excerpts(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let target_epoch = req_str(operation, "epoch")?;
    let parts = operation["parts"]
        .as_array()
        .ok_or_else(|| ReadError::Message("parts must be an array".to_owned()))?;
    let head = context_head(conn, session, epoch)?;
    if head["epoch"].as_str() != Some(target_epoch) {
        return Ok(json!({ "kind": "continuation-excerpts", "excerpts": [] }));
    }
    let mut size_stmt = conn.prepare_cached(
        "SELECT octet_length(output_blob) AS blob_bytes FROM journal_items
         WHERE session_id=? AND epoch=? AND item_id=? AND revision=? AND hidden=0 AND kind=?",
    )?;
    let mut read_stmt = conn.prepare_cached(
        "SELECT substr(output_blob, 1, ?) AS prefix FROM journal_items
         WHERE session_id=? AND epoch=? AND item_id=? AND revision=? AND hidden=0 AND kind=?",
    )?;
    let mut remaining_bytes = MAX_STORED_OUTPUT_EXCERPT_TOTAL_BLOB_BYTES;
    let mut excerpts = Vec::new();
    for part in parts.iter().take(MAX_CONTINUATION_EXCERPTS) {
        let item_id = req_str(part, "itemId")?;
        let revision = req_i64(part, "revision")?;
        let field = req_str(part, "field")?;
        let kind_val = if field == "patch" {
            "diff"
        } else {
            "tool-call"
        };
        let blob_bytes: Option<i64> = size_stmt
            .query_row(
                params![session, epoch, item_id, revision, kind_val],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        let Some(bytes_i64) = blob_bytes else {
            excerpts.push(Value::Null);
            continue;
        };
        let bytes = usize::try_from(bytes_i64).unwrap_or(0);
        if bytes == 0 || bytes > MAX_STORED_OUTPUT_EXCERPT_BLOB_BYTES || bytes > remaining_bytes {
            excerpts.push(Value::Null);
            continue;
        }
        remaining_bytes -= bytes;
        let prefix_blob: Option<Vec<u8>> = read_stmt
            .query_row(
                params![
                    STORED_OUTPUT_EXCERPT_READ_BYTES,
                    session,
                    epoch,
                    item_id,
                    revision,
                    kind_val
                ],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        let decoded = prefix_blob
            .as_deref()
            .and_then(decode_stored_output_excerpt);
        excerpts.push(decoded.map_or(Value::Null, |s| json!(s)));
    }
    Ok(json!({ "kind": "continuation-excerpts", "excerpts": excerpts }))
}

fn decode_stored_output_excerpt(blob: &[u8]) -> Option<String> {
    if blob.len() < 9 || blob[0] != 1 {
        return None;
    }
    let frame = &blob[1..];
    if frame.len() < 6 {
        return None;
    }
    let descriptor = frame[4];
    let single_segment = (descriptor & 0x20) != 0;
    let size_flag = descriptor >> 6;
    let size_bytes: usize = if size_flag == 0 {
        usize::from(single_segment)
    } else {
        1usize << size_flag
    };
    let dict_bytes = [0usize, 1, 2, 4][(descriptor & 3) as usize];
    let header_end = 5 + usize::from(!single_segment) + dict_bytes + size_bytes;
    if header_end + ZSTD_BLOCK_HEADER_BYTES > frame.len() {
        return None;
    }
    let header = u32::from(frame[header_end])
        | (u32::from(frame[header_end + 1]) << 8)
        | (u32::from(frame[header_end + 2]) << 16);
    let last_block = (header & 1) != 0;
    let block_type = (header >> 1) & 3;
    let block_size = (header >> 3) as usize;
    let end = header_end
        + ZSTD_BLOCK_HEADER_BYTES
        + if block_type == 1 { 1 } else { block_size }
        + if last_block && (descriptor & 4) != 0 {
            ZSTD_CHECKSUM_BYTES
        } else {
            0
        };
    if block_type == 3 || block_size > MAX_ZSTD_BLOCK_BYTES || end > frame.len() {
        return None;
    }
    let framed_buf;
    let input: &[u8] = if last_block {
        &frame[..end]
    } else {
        let block = &frame[header_end..end];
        let mut f = Vec::with_capacity(6 + block.len());
        f.extend_from_slice(&frame[..4]);
        f.push(0);
        f.push((ZSTD_WINDOW_LOG - 10) << 3);
        f.extend_from_slice(block);
        f[6] |= 1;
        framed_buf = f;
        &framed_buf
    };
    let mut decoder = zstd::stream::read::Decoder::new(input).ok()?;
    let mut json_buf = Vec::new();
    decoder
        .by_ref()
        .take((MAX_ZSTD_BLOCK_BYTES + 1) as u64)
        .read_to_end(&mut json_buf)
        .ok()?;
    if json_buf.len() > MAX_ZSTD_BLOCK_BYTES {
        return None;
    }
    if last_block {
        let text: String = serde_json::from_slice(&json_buf).ok()?;
        let utf16_len = text.encode_utf16().count();
        return Some(if utf16_len <= EXCERPT_EDGE_CHARS * 2 {
            text
        } else {
            format!(
                "{}\n…\n{}",
                slice_utf16(&text, EXCERPT_EDGE_CHARS),
                slice_tail_utf16(&text, EXCERPT_EDGE_CHARS)
            )
        });
    }
    let prefix_end = json_buf.len().min(JSON_PREFIX_BYTES);
    let prefix = decode_utf8_streaming_prefix(&json_buf[..prefix_end]);
    let literal = match_json_string_prefix(&prefix)?;
    let quoted = format!("{literal}\"");
    let text: String = serde_json::from_str(&quoted).ok()?;
    Some(format!("{}\n…", slice_utf16(&text, EXCERPT_EDGE_CHARS)))
}

fn decode_utf8_streaming_prefix(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_owned(),
        Err(e) => {
            let valid = e.valid_up_to();
            if e.error_len().is_none() {
                std::str::from_utf8(&bytes[..valid])
                    .unwrap_or("")
                    .to_owned()
            } else {
                String::from_utf8_lossy(bytes).into_owned()
            }
        }
    }
}

fn match_json_string_prefix(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    if bytes.first().copied() != Some(b'"') {
        return None;
    }
    let mut i = 1;
    let mut last_good = 1;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' {
            last_good = i;
            break;
        } else if b == b'\\' {
            if i + 1 >= bytes.len() {
                break;
            }
            let esc = bytes[i + 1];
            match esc {
                b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => {
                    i += 2;
                    last_good = i;
                }
                b'u' | b'U' => {
                    if i + 6 <= bytes.len()
                        && bytes[i + 2..i + 6].iter().all(|c| c.is_ascii_hexdigit())
                    {
                        i += 6;
                        last_good = i;
                    } else {
                        break;
                    }
                }
                _ => break,
            }
        } else if b.is_ascii() {
            i += 1;
            last_good = i;
        } else {
            let ch_len = s[i..].chars().next()?.len_utf8();
            i += ch_len;
            last_good = i;
        }
    }
    Some(s[..last_good].to_owned())
}

fn spill_continuation(
    conn: &Connection,
    session: &str,
    epoch: &str,
    spill: &Value,
) -> Result<Value, ReadError> {
    let item_id = req_str(spill, "itemId")?;
    let revision = req_i64(spill, "revision")?;
    let field = req_str(spill, "field")?;
    let path = req_str(spill, "path")?;
    let json_path = format!("$.body.{field}.head");
    let row = conn
        .query_row(
            "SELECT CASE WHEN octet_length(output_blob) IS NULL
                THEN CAST(json_extract(payload_json,?) AS BLOB) END AS bytes,
              CASE WHEN octet_length(output_blob) IS NOT NULL THEN payload_json END AS stored_json,
              output_blob
             FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0 AND revision=?",
            params![json_path, session, epoch, item_id, revision],
            |row| {
                let bytes: Option<Vec<u8>> = match row.get_ref(0)? {
                    ValueRef::Blob(b) => Some(b.to_vec()),
                    _ => None,
                };
                let stored_json: Option<String> = row.get(1)?;
                let output_blob: Option<Vec<u8>> = match row.get_ref(2)? {
                    ValueRef::Blob(b) => Some(b.to_vec()),
                    _ => None,
                };
                Ok((bytes, stored_json, output_blob))
            },
        )
        .optional()?;
    let bytes: Option<Vec<u8>> = match row {
        Some((_, Some(stored_json), Some(blob))) => {
            let mut item = read_stored_item(conn, session, epoch, &stored_json, Some(&blob), None)?;
            if has_stored_output(&item) {
                item = journal_item_output_preview(item);
            }
            item["body"][field]["head"]
                .as_str()
                .map(|s| s.as_bytes().to_vec())
        }
        Some((Some(b), _, None)) => Some(b),
        _ => None,
    };
    let Some(bytes) = bytes else {
        return Ok(json!({ "kind": "continuation-spill", "bytes": null }));
    };
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| ReadError::Message(e.to_string()))?;
    let mut offset = 0;
    while offset < bytes.len() {
        let end = (offset + SPILL_WRITE_BYTES).min(bytes.len());
        let written = file
            .write(&bytes[offset..end])
            .map_err(|e| ReadError::Message(e.to_string()))?;
        if written == 0 {
            return Err(ReadError::Message("short write".to_owned()));
        }
        offset += written;
    }
    Ok(json!({ "kind": "continuation-spill", "bytes": bytes.len() }))
}

fn read_continuation_context(
    conn: &Connection,
    session: &str,
    epoch: &str,
    operation: &Value,
) -> Result<Value, ReadError> {
    let cursor = context_head(conn, session, epoch)?;
    let clear: i64 = conn
        .query_row(
            "SELECT MAX(sequence) FROM journal_items INDEXED BY journal_items_context_clear
             WHERE session_id=? AND epoch=? AND hidden=0 AND context_clear=1",
            params![session, epoch],
            |row| row.get::<_, Option<i64>>(0),
        )?
        .unwrap_or(0);
    let boundary = operation.get("boundary").filter(|v| v.is_object());
    let check_history_only = boundary
        .and_then(|b| b["checkHistoryOnly"].as_bool())
        .unwrap_or(false);
    let exclude_status = boundary
        .and_then(|b| b["excludeStatus"].as_bool())
        .unwrap_or(false);
    if (check_history_only || exclude_status) && !prompt_eligibility_ready(conn, session)? {
        return Ok(json!({
            "kind": "continuation-context",
            "context": {
                "cursor": cursor,
                "items": [],
                "submissions": [],
                "continued": [],
                "truncated": false,
                "promptEligibilityPending": true,
            }
        }));
    }
    if check_history_only {
        let b = boundary.unwrap();
        let before_fence = req_i64(b, "beforeFence")?;
        let has_history =
            has_conversation_history_since_clear(conn, session, epoch, clear, before_fence)?;
        return Ok(json!({
            "kind": "continuation-context",
            "context": {
                "cursor": cursor,
                "items": [],
                "submissions": [],
                "continued": [],
                "truncated": false,
                "hasConversationHistory": has_history,
            }
        }));
    }
    if let Some(min_fence) = boundary.and_then(|b| b["checkConsumedAtOrAfterFence"].as_i64()) {
        let b = boundary.unwrap();
        let before_fence = req_i64(b, "beforeFence")?;
        let exclude_sub = req_str(b, "excludeSubmission")?;
        let consumed = has_accepted_ordinary_submission_after(
            conn,
            session,
            epoch,
            min_fence,
            before_fence,
            &submission_key(exclude_sub),
        )?;
        return Ok(json!({
            "kind": "continuation-context",
            "context": {
                "cursor": cursor,
                "items": [],
                "submissions": [],
                "continued": [],
                "truncated": false,
                "handoffAlreadyConsumed": consumed,
            }
        }));
    }
    if exclude_status {
        let b = boundary.unwrap();
        let (items, continued, truncated) =
            read_handoff_continuation(conn, session, epoch, clear, b)?;
        let subs = read_selected_item_submissions(conn, session, epoch, clear, b, &items)?;
        return Ok(json!({
            "kind": "continuation-context",
            "context": {
                "cursor": cursor,
                "items": items,
                "submissions": subs,
                "continued": continued,
                "truncated": truncated,
            }
        }));
    }

    let mut remaining_bytes = boundary
        .and_then(|b| b["maxReplyBytes"].as_i64())
        .map(|v| v as isize);
    let mut remaining_rows = boundary
        .and_then(|b| b["maxScanRows"].as_i64())
        .map(|v| v as isize);
    let has_budget = remaining_bytes.is_some();
    let mut items: Vec<Value> = Vec::new();
    let mut continued: Vec<Value> = Vec::new();
    let mut truncated = false;
    let mut after: Option<(i64, i64, i64)> = None;
    loop {
        let (page_items, page_continued, page_trunc, next) = read_continuation_items_page(
            conn,
            session,
            epoch,
            clear,
            boundary,
            after,
            &mut remaining_bytes,
            items.len(),
            &mut remaining_rows,
        )?;
        if page_trunc {
            truncated = true;
        }
        let base_idx = items.len();
        for mut part in page_continued {
            if let Some(idx) = part["index"].as_u64() {
                part["index"] = json!(idx as usize + base_idx);
            }
            continued.push(part);
        }
        items.extend(page_items);
        if next.is_none() {
            break;
        }
        after = next;
    }
    if has_budget {
        items.reverse();
        continued.reverse();
        for part in &mut continued {
            if let Some(idx) = part["index"].as_u64() {
                part["index"] = json!(items.len() - 1 - idx as usize);
            }
        }
    }
    let submissions = match boundary {
        Some(b) => read_selected_item_submissions(conn, session, epoch, clear, b, &items)?,
        None => read_all_continuation_submissions(conn, session, epoch, clear)?,
    };
    Ok(json!({
        "kind": "continuation-context",
        "context": {
            "cursor": cursor,
            "items": items,
            "submissions": submissions,
            "continued": continued,
            "truncated": truncated,
        }
    }))
}

fn prompt_eligibility_ready(conn: &Connection, session: &str) -> Result<bool, ReadError> {
    if !table_exists(conn, "journal_prompt_backfill")? {
        return Ok(true);
    }
    let pending: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM journal_prompt_backfill WHERE done=0 AND session_id IN (?, '') LIMIT 1",
            [session],
            |row| row.get(0),
        )
        .optional()?;
    Ok(pending.is_none())
}

fn has_conversation_history_since_clear(
    conn: &Connection,
    session: &str,
    epoch: &str,
    clear: i64,
    before_fence: i64,
) -> Result<bool, ReadError> {
    let accepted: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM journal_submission_attempts INDEXED BY journal_submission_acceptance
             WHERE session_id=? AND epoch=? AND dispatch_state='accepted'
               AND accepted_sequence IS NOT NULL AND accepted_sequence>? AND dispatch_fence<?
             LIMIT 1",
            params![session, epoch, clear, before_fence],
            |row| row.get(0),
        )
        .optional()?;
    if accepted.is_some() {
        return Ok(true);
    }
    let prose: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM journal_items INDEXED BY journal_items_status_prose
             WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
               AND message_role='assistant' AND command_entry=0 AND assistant_prose=1
               AND sequence>? AND owner_fence<?
             LIMIT 1",
            params![session, epoch, clear, before_fence],
            |row| row.get(0),
        )
        .optional()?;
    if prose.is_some() {
        return Ok(true);
    }
    if table_exists(conn, "journal_delivered_prompts")? {
        let prompt: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM journal_delivered_prompts INDEXED BY journal_delivered_prompt_position
             WHERE session_id=? AND epoch=? AND sequence>? AND owner_fence<?)",
            params![session, epoch, clear, before_fence],
            |row| row.get(0),
        )?;
        if prompt {
            return Ok(true);
        }
    }
    let mut stmt = conn.prepare_cached(
        "SELECT message_role FROM journal_items INDEXED BY journal_items_visible_position
         WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>? AND owner_fence<?
         ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?",
    )?;
    let mut rows = stmt.query(params![
        session,
        epoch,
        clear,
        before_fence,
        HISTORY_CHECK_FALLBACK_SCAN_LIMIT
    ])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, Option<String>>(0)?.as_deref() == Some("assistant") {
            return Ok(true);
        }
    }
    Ok(false)
}

fn is_prompt_command(body: &Value) -> bool {
    body.get("command").is_some()
        || body.get("sentAs").is_some()
        || body["blocks"]
            .as_array()
            .and_then(|blocks| {
                blocks
                    .iter()
                    .filter(|block| block["type"] == "text")
                    .filter_map(|block| block["text"].as_str())
                    .find(|text| !text.is_empty())
            })
            .is_some_and(|text| text.starts_with('/'))
}

fn has_accepted_ordinary_submission_after(
    conn: &Connection,
    session: &str,
    epoch: &str,
    min_fence: i64,
    before_fence: i64,
    exclude_item_id: &str,
) -> Result<bool, ReadError> {
    let mut stmt = conn.prepare_cached(
        "SELECT item_id FROM journal_submission_attempts INDEXED BY journal_submission_acceptance
         WHERE session_id=? AND epoch=? AND dispatch_state='accepted'
           AND accepted_sequence IS NOT NULL AND item_id<>?
           AND COALESCE(handover_fence, dispatch_fence)>=?
           AND COALESCE(handover_fence, dispatch_fence)<?
         ORDER BY accepted_sequence DESC",
    )?;
    let mut rows = stmt.query(params![
        session,
        epoch,
        exclude_item_id,
        min_fence,
        before_fence
    ])?;
    let mut attempt_stmt = conn.prepare_cached(
        "SELECT admission_body_json FROM journal_submission_attempts
         WHERE session_id=? AND epoch=? AND item_id=? AND current=1 LIMIT 1",
    )?;
    let mut body_stmt = conn.prepare_cached(
        "SELECT json_extract(payload_json, '$.body') FROM journal_items
         WHERE session_id=? AND epoch=? AND item_id=? LIMIT 1",
    )?;
    while let Some(row) = rows.next()? {
        let item_id = row.get::<_, String>(0)?;
        let current: Option<String> = attempt_stmt
            .query_row(params![session, epoch, item_id], |r| r.get(0))
            .optional()?
            .flatten();
        let raw_body = match current {
            Some(body) => Some(body),
            None => body_stmt
                .query_row(params![session, epoch, item_id], |r| r.get(0))
                .optional()?
                .flatten(),
        };
        if let Some(raw) = raw_body {
            if let Ok(body) = serde_json::from_str::<Value>(&raw) {
                if body["kind"].as_str() == Some("message") && !is_prompt_command(&body) {
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

#[derive(Clone)]
struct ResolvedCont {
    item: Value,
    taken: Option<(&'static str, usize)>,
}

fn excerpt_utf8(text: &str, allowance: usize) -> String {
    let bytes = text.as_bytes();
    if bytes.len() <= allowance {
        return text.to_owned();
    }
    let half = (allowance / 2).max(64);
    let head = String::from_utf8_lossy(&bytes[..half.min(bytes.len())]);
    let tail_start = bytes.len().saturating_sub(half);
    let tail = String::from_utf8_lossy(&bytes[tail_start..]);
    format!("{head}\n…\n{tail}")
}

fn fit_oversized_item_to_budget(item: &mut Value, max_bytes: usize) -> bool {
    if max_bytes == 0 {
        return false;
    }
    match item["body"]["kind"].as_str() {
        Some("message") => {
            let Some(blocks) = item["body"]["blocks"].as_array().cloned() else {
                return false;
            };
            if blocks.is_empty() {
                return false;
            }
            let mut shell = item.clone();
            shell["body"]["blocks"] = json!([]);
            let mut used = json_bytes(&shell);
            let mut kept = Vec::new();
            let mut changed = false;
            for block in blocks {
                let size = json_bytes(&block) + 1;
                if used + size <= max_bytes {
                    kept.push(block);
                    used += size;
                    continue;
                }
                changed = true;
                if kept.is_empty() {
                    if let Some(text) = block["text"].as_str() {
                        let allowance = max_bytes.saturating_sub(used).saturating_sub(64).max(256);
                        let mut b = block.clone();
                        b["text"] = json!(excerpt_utf8(text, allowance));
                        kept.push(b);
                    }
                }
                break;
            }
            if changed {
                item["body"]["blocks"] = json!(kept);
            }
            changed
        }
        Some("tool-call") => {
            let input_val = &item["body"]["input"];
            let serialized_input = match input_val.as_str() {
                Some(s) => s.to_owned(),
                None if input_val.is_null() => String::new(),
                None => input_val.to_string(),
            };
            let mut shell = item.clone();
            shell["body"]["input"] = json!("");
            if let Some(obj) = shell["body"].as_object_mut() {
                obj.remove("output");
            }
            let shell_bytes = json_bytes(&shell);
            let mut changed = false;
            if let Some(head) = item["body"]["output"]["head"].as_str().map(str::to_owned) {
                let output_limit = (max_bytes.saturating_sub(shell_bytes) / 2)
                    .saturating_sub(128)
                    .max(256);
                if head.len() > output_limit {
                    item["body"]["output"]["head"] = json!(excerpt_utf8(&head, output_limit));
                    changed = true;
                }
            }
            let mut empty_input = item.clone();
            empty_input["body"]["input"] = json!("");
            let empty_input_bytes = json_bytes(&empty_input);
            let remaining = max_bytes
                .saturating_sub(empty_input_bytes)
                .saturating_sub(64)
                .max(256);
            if serialized_input.len() > remaining {
                item["body"]["input"] = json!(excerpt_utf8(&serialized_input, remaining));
                changed = true;
            }
            changed
        }
        Some("diff") => {
            let allowance = max_bytes.saturating_sub(512).max(256);
            if let Some(head) = item["body"]["patch"]["head"].as_str().map(str::to_owned) {
                if head.len() > allowance {
                    item["body"]["patch"]["head"] = json!(excerpt_utf8(&head, allowance));
                    return true;
                }
            }
            false
        }
        Some("status") if item["body"].get("failure").is_none() => {
            let allowance = max_bytes.saturating_sub(512).max(256);
            if let Some(text) = item["body"]["text"].as_str().map(str::to_owned) {
                if text.len() > allowance {
                    item["body"]["text"] = json!(excerpt_utf8(&text, allowance));
                    return true;
                }
            }
            false
        }
        Some("approval") => {
            let allowance = max_bytes.saturating_sub(512).max(256);
            if let Some(detail) = item["body"]["detail"].as_str().map(str::to_owned) {
                if detail.len() > allowance {
                    item["body"]["detail"] = json!(excerpt_utf8(&detail, allowance));
                    return true;
                }
            }
            false
        }
        Some("question") => {
            let allowance = max_bytes.saturating_sub(512).max(256);
            if let Some(q) = item["body"]["question"].as_str().map(str::to_owned) {
                if q.len() > allowance {
                    item["body"]["question"] = json!(excerpt_utf8(&q, allowance));
                    return true;
                }
            }
            false
        }
        _ => false,
    }
}

fn take_continued_field(item: &mut Value) -> Option<(&'static str, usize)> {
    let field = match item["body"]["kind"].as_str() {
        Some("tool-call") => "output",
        Some("diff") => "patch",
        _ => return None,
    };
    let bytes = item["body"][field]
        .get("continued")
        .and_then(Value::as_u64)?;
    if let Some(obj) = item["body"][field].as_object_mut() {
        obj.remove("continued");
    }
    Some((field, bytes as usize))
}

fn resolve_inline_continuation(
    conn: &Connection,
    session: &str,
    epoch: &str,
    parsed: Value,
    blob: Option<&[u8]>,
    owner_json: Option<&str>,
) -> Result<ResolvedCont, ReadError> {
    let mut item = hydrate_stored_item_value(conn, session, epoch, parsed, blob, owner_json)?;
    let taken = take_continued_field(&mut item);
    Ok(ResolvedCont { item, taken })
}

fn restored_row_bytes(row_json: &str, item: &Value) -> Option<usize> {
    let field = match item["body"]["kind"].as_str() {
        Some("tool-call") => "output",
        Some("diff") => "patch",
        _ => return None,
    };
    let payload = &item["body"][field];
    let marker = &payload["stored"];
    let jb = marker["jsonBytes"].as_u64()? as usize;
    let truncated = marker["truncated"].as_bool()?;
    let mut restored = json!({
        "head": "",
        "byteLength": payload["byteLength"],
    });
    if let Some(d) = payload.get("digest") {
        restored["digest"] = d.clone();
    }
    restored["truncated"] = json!(truncated);
    Some(row_json.len() - json_bytes(payload) + json_bytes(&restored) - 2 + jb)
}

fn resolve_stored_continuation(
    conn: &Connection,
    session: &str,
    epoch: &str,
    row_json: &str,
    parsed: Value,
    blob: Option<&[u8]>,
    owner_json: Option<&str>,
) -> Result<ResolvedCont, ReadError> {
    let field = match parsed["body"]["kind"].as_str() {
        Some("tool-call") => "output",
        Some("diff") => "patch",
        _ => return resolve_inline_continuation(conn, session, epoch, parsed, blob, owner_json),
    };
    let payload = &parsed["body"][field];
    let Some(truncated) = payload["stored"]["truncated"].as_bool() else {
        return resolve_inline_continuation(conn, session, epoch, parsed, blob, owner_json);
    };
    let byte_length = payload["byteLength"].as_u64().unwrap_or(0) as usize;
    let jb_opt = payload["stored"]["jsonBytes"].as_u64().map(|v| v as usize);
    let (min_text_bytes, max_text_bytes) = if !truncated {
        (byte_length, byte_length)
    } else {
        let max_unescaped = jb_opt.map(|jb| jb.saturating_sub(2)).unwrap_or(byte_length);
        let min_tb = jb_opt.map(|_| max_unescaped.div_ceil(6)).unwrap_or(0);
        (min_tb, byte_length.min(max_unescaped))
    };
    let restored_bytes = restored_row_bytes(row_json, &parsed);
    let min_row_bytes = restored_bytes.unwrap_or_else(|| {
        let mut stripped = json!({
            "head": "",
            "byteLength": payload["byteLength"],
        });
        if let Some(d) = payload.get("digest") {
            stripped["digest"] = d.clone();
        }
        stripped["truncated"] = json!(truncated);
        row_json.len() - json_bytes(payload) + json_bytes(&stripped) + min_text_bytes
    });
    if min_row_bytes > CONTINUED_ROW_BYTES && min_text_bytes > CONTINUED_TEXT_BYTES {
        let mut excerpt = parsed;
        let p = &excerpt["body"][field];
        let mut new_p = json!({
            "head": p["head"],
            "byteLength": p["byteLength"],
        });
        if let Some(d) = p.get("digest") {
            new_p["digest"] = d.clone();
        }
        new_p["truncated"] = json!(truncated);
        excerpt["body"][field] = new_p;
        return Ok(ResolvedCont {
            item: hydrate_item_owner(excerpt, owner_json),
            taken: Some((field, max_text_bytes)),
        });
    }
    if restored_bytes.is_some_and(|b| b <= CONTINUED_ROW_BYTES)
        || max_text_bytes <= CONTINUED_TEXT_BYTES
    {
        let item = hydrate_stored_item_value(conn, session, epoch, parsed, blob, owner_json)?;
        return Ok(ResolvedCont { item, taken: None });
    }
    let owned = hydrate_item_owner(parsed, owner_json);
    let held_blob;
    let blob_slice = match blob {
        Some(b) => Some(b),
        None => {
            let item_id = owned["itemId"].as_str().unwrap_or("");
            let revision = owned["revision"].as_i64().unwrap_or(0);
            held_blob = conn
                .query_row(
                    "SELECT output_blob FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND revision=?",
                    params![session, epoch, item_id, revision],
                    |row| row.get::<_, Option<Vec<u8>>>(0),
                )
                .optional()?
                .flatten();
            held_blob.as_deref()
        }
    };
    let bounded_result = hydrate_output_bounded(&owned, blob_slice, MAX_INLINE_STORED_JSON_BYTES);
    match bounded_result {
        Some(Some(mut hydrated)) => {
            let bytes_val = restored_bytes.unwrap_or_else(|| json_bytes(&hydrated));
            let text_bytes = hydrated["body"][field]["head"]
                .as_str()
                .map(str::len)
                .unwrap_or(0);
            let taken = if text_bytes > CONTINUED_TEXT_BYTES && bytes_val > CONTINUED_ROW_BYTES {
                let (raw_len, replaced) = {
                    let raw = hydrated["body"][field]["head"]
                        .as_str()
                        .unwrap_or("")
                        .as_bytes();
                    let head = String::from_utf8_lossy(&raw[..EXCERPT_BYTES.min(raw.len())]);
                    let tail =
                        String::from_utf8_lossy(&raw[raw.len().saturating_sub(EXCERPT_BYTES)..]);
                    (raw.len(), format!("{head}\n…\n{tail}"))
                };
                hydrated["body"][field]["head"] = json!(replaced);
                Some((field, raw_len))
            } else {
                None
            };
            Ok(ResolvedCont {
                item: hydrated,
                taken,
            })
        }
        Some(None) => Ok(ResolvedCont {
            item: owned,
            taken: None,
        }),
        None => {
            // Exceeds bound
            let mut excerpt = owned;
            let p = &excerpt["body"][field];
            let mut new_p = json!({
                "head": p["head"],
                "byteLength": p["byteLength"],
            });
            if let Some(d) = p.get("digest") {
                new_p["digest"] = d.clone();
            }
            new_p["truncated"] = json!(truncated);
            excerpt["body"][field] = new_p;
            Ok(ResolvedCont {
                item: excerpt,
                taken: Some((field, max_text_bytes)),
            })
        }
    }
}

/// Returns `None` if exceeds_bound, `Some(Some(hydrated))` if hydrated, `Some(None)` if unreadable.
fn hydrate_output_bounded(
    item: &Value,
    blob: Option<&[u8]>,
    max_json_bytes: usize,
) -> Option<Option<Value>> {
    let field = match item["body"]["kind"].as_str() {
        Some("tool-call") => "output",
        Some("diff") => "patch",
        _ => return Some(None),
    };
    let payload = &item["body"][field];
    let stored_truncated = payload["stored"]["truncated"].as_bool()?;
    let byte_length = payload["byteLength"].as_u64()?;
    let Some(b) = blob.filter(|b| b.len() >= 2 && b[0] == 1) else {
        return Some(None);
    };
    let Ok(mut decoder) = zstd::stream::read::Decoder::new(&b[1..]) else {
        return Some(None);
    };
    let mut json = Vec::new();
    if decoder
        .by_ref()
        .take((max_json_bytes + 1) as u64)
        .read_to_end(&mut json)
        .is_err()
    {
        return Some(None);
    }
    if json.len() > max_json_bytes {
        return None;
    }
    let Ok(text) = serde_json::from_slice::<String>(&json) else {
        return Some(None);
    };
    if !stored_truncated && text.len() as u64 != byte_length {
        return Some(None);
    }
    let mut restored = item.clone();
    let mut new_payload = json!({
        "head": text,
        "byteLength": payload["byteLength"],
    });
    if let Some(d) = payload.get("digest") {
        new_payload["digest"] = d.clone();
    }
    new_payload["truncated"] = json!(stored_truncated);
    restored["body"][field] = new_payload;
    Some(Some(restored))
}

type ContPageRows = (Vec<Value>, Vec<Value>, bool, Option<(i64, i64, i64)>);

#[allow(clippy::too_many_arguments)]
fn read_continuation_items_page(
    conn: &Connection,
    session: &str,
    epoch: &str,
    clear: i64,
    boundary: Option<&Value>,
    after: Option<(i64, i64, i64)>,
    remaining_bytes: &mut Option<isize>,
    prior: usize,
    remaining_rows: &mut Option<isize>,
) -> Result<ContPageRows, ReadError> {
    let has_budget = remaining_bytes.is_some();
    let (cmp, dir) = if has_budget {
        ("<", "DESC")
    } else {
        (">", "ASC")
    };
    let page_limit = match remaining_rows {
        Some(rem) => (PAGE as isize).min((*rem).max(0)) as i64,
        None => PAGE as i64,
    };
    if page_limit == 0 {
        return Ok((Vec::new(), Vec::new(), true, None));
    }
    let payload_sql = export_payload_sql(has_budget);
    let clipped_sql = if has_budget { ITEM_CLIPPED_SQL } else { "0" };
    let boundary_sql = if boundary.is_some() {
        "AND owner_fence<? AND item_id<>?"
    } else {
        ""
    };
    let after_sql = if after.is_some() {
        format!("AND (sequence, sequence_index, ordinal){cmp}(?, ?, ?)")
    } else {
        String::new()
    };
    let sql = format!(
        "SELECT {payload_sql} AS payload_json,
           {clipped_sql} AS clipped,
           {EXPORT_STORED_BLOB} AS output_blob, item_owner_json,
           sequence, sequence_index, ordinal
         FROM journal_items INDEXED BY journal_items_visible_position
         WHERE session_id=? AND epoch=? AND hidden=0 AND sequence>?
           {boundary_sql}
           {after_sql}
         ORDER BY sequence {dir}, sequence_index {dir}, ordinal {dir} LIMIT ?"
    );
    let mut param_vals: Vec<rusqlite::types::Value> = vec![
        session.to_owned().into(),
        epoch.to_owned().into(),
        clear.into(),
    ];
    if let Some(b) = boundary {
        let before_fence = req_i64(b, "beforeFence")?;
        let exclude_sub = req_str(b, "excludeSubmission")?;
        param_vals.push(before_fence.into());
        param_vals.push(submission_key(exclude_sub).into());
    }
    if let Some((a_seq, a_idx, a_ord)) = after {
        param_vals.push(a_seq.into());
        param_vals.push(a_idx.into());
        param_vals.push(a_ord.into());
    }
    param_vals.push(page_limit.into());

    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query(rusqlite::params_from_iter(param_vals))?;
    let mut items = Vec::new();
    let mut continued = Vec::new();
    let mut budgeted = false;
    let mut truncated = false;
    let mut count: i64 = 0;
    let mut last_pos = None;
    while let Some(row) = rows.next()? {
        let raw_json = row.get::<_, String>(0)?;
        let clipped = row.get::<_, i64>(1)? == 1;
        let blob = match row.get_ref(2)? {
            ValueRef::Blob(b) => Some(b.to_vec()),
            _ => None,
        };
        let owner_json = row.get::<_, Option<String>>(3)?;
        let seq = row.get::<_, i64>(4)?;
        let seq_idx = row.get::<_, i64>(5)?;
        let ord = row.get::<_, i64>(6)?;
        last_pos = Some((seq, seq_idx, ord));
        count += 1;
        if let Some(ref mut rem) = *remaining_rows {
            *rem -= 1;
        }
        let parsed = parse_json_str(&raw_json)?;
        let stored = has_stored_output(&parsed);
        let mut resolved = if stored {
            resolve_stored_continuation(
                conn,
                session,
                epoch,
                &raw_json,
                parsed,
                blob.as_deref(),
                owner_json.as_deref(),
            )?
        } else {
            resolve_inline_continuation(
                conn,
                session,
                epoch,
                parsed,
                blob.as_deref(),
                owner_json.as_deref(),
            )?
        };
        let mut trimmed = false;
        if let Some(ref mut rem_bytes) = *remaining_bytes {
            let mut item_bytes = if stored {
                json_bytes(&resolved.item)
            } else {
                raw_json.len()
            } as isize;
            if prior + items.len() == 0 && item_bytes > *rem_bytes {
                trimmed =
                    fit_oversized_item_to_budget(&mut resolved.item, (*rem_bytes).max(0) as usize);
                if trimmed {
                    item_bytes = json_bytes(&resolved.item) as isize;
                }
            }
            let has_any = !(prior == 0 && items.is_empty());
            let fits = !has_any || *rem_bytes >= item_bytes;
            if !fits {
                budgeted = true;
                truncated = true;
                break;
            }
            *rem_bytes -= item_bytes;
        }
        if clipped || trimmed {
            truncated = true;
        }
        if let Some((field, bytes)) = resolved.taken {
            let mut obj = serde_json::Map::new();
            obj.insert("index".to_owned(), json!(items.len()));
            obj.insert("itemId".to_owned(), resolved.item["itemId"].clone());
            if let Some(rev) = resolved.item.get("revision").filter(|v| !v.is_null()) {
                obj.insert("revision".to_owned(), rev.clone());
            }
            obj.insert("field".to_owned(), json!(field));
            obj.insert("bytes".to_owned(), json!(bytes));
            continued.push(Value::Object(obj));
        }
        items.push(resolved.item);
    }
    if remaining_rows.is_some_and(|r| r <= 0) && count == page_limit {
        budgeted = true;
        truncated = true;
    }
    let next = if !budgeted && count == page_limit {
        last_pos
    } else {
        None
    };
    Ok((items, continued, truncated, next))
}

fn read_handoff_continuation(
    conn: &Connection,
    session: &str,
    epoch: &str,
    clear: i64,
    boundary: &Value,
) -> Result<(Vec<Value>, Vec<Value>, bool), ReadError> {
    let before_fence = req_i64(boundary, "beforeFence")?;
    let exclude_sub = req_str(boundary, "excludeSubmission")?;
    let exclude_item_id = submission_key(exclude_sub);
    let budget = boundary["maxReplyBytes"].as_u64().map(|v| v as usize);
    let scan_limit = boundary["maxScanRows"].as_i64().unwrap_or(256);
    let has_delivered_prompts = table_exists(conn, "journal_delivered_prompts")?;

    let prompt_exists_sql = if has_delivered_prompts {
        "WHEN prompt=1 AND EXISTS (
           SELECT 1 FROM journal_delivered_prompts AS p
           WHERE p.session_id=items.session_id AND p.epoch=items.epoch AND p.item_id=items.item_id
         ) THEN 'user'"
    } else {
        "WHEN prompt=1 THEN 'user'"
    };
    let handoff_columns = format!(
        "item_id, ordinal, kind, message_role, item_owner_json,
         CASE {prompt_exists_sql}
           WHEN root=1 AND message_role='assistant' AND command_entry=0 AND assistant_prose=1 THEN 'assistant'
         END AS priority_role,
         CASE WHEN kind='status' OR message_role='reasoning' THEN NULL
           WHEN kind='message' THEN CASE WHEN octet_length(payload_json)<=? THEN payload_json END
           ELSE {} END AS payload_json,
         CASE WHEN kind NOT IN ('status','message') THEN {ITEM_CLIPPED_SQL} ELSE 0 END AS clipped,
         CASE WHEN kind IN ('tool-call','diff') THEN {EXPORT_STORED_BLOB} END AS output_blob",
        export_payload_sql(true)
    );
    let budget_sql = budget.unwrap_or(usize::MAX / 2) as i64;

    #[derive(Clone)]
    struct Candidate {
        item: Value,
        taken: Option<(&'static str, usize)>,
        bytes: usize,
        clipped: bool,
        role: Option<String>,
        ordinal: i64,
    }

    let mut hydrated: HashMap<String, Option<Candidate>> = HashMap::new();
    let hydrate_row = |hydrated: &mut HashMap<String, Option<Candidate>>,
                       item_id: String,
                       ordinal: i64,
                       owner_json: Option<String>,
                       priority_role: Option<String>,
                       payload_json: Option<String>,
                       clipped_col: i64,
                       output_blob: Option<Vec<u8>>|
     -> Result<Option<Candidate>, ReadError> {
        let mut candidate_item = match payload_json.as_deref() {
            Some(j) => parse_json_str(j)?,
            None => match read_large_handoff_message(
                conn,
                session,
                epoch,
                &item_id,
                budget.unwrap_or(16 * 1024 * 1024),
            )? {
                Some(it) => it,
                None => {
                    hydrated.insert(item_id, None);
                    return Ok(None);
                }
            },
        };
        let json_size = payload_json.as_ref().map_or(0, String::len);
        let mut text_clipped = false;
        if payload_json.is_some() && json_size > CONTINUED_ROW_BYTES {
            if let Some(blocks) = candidate_item["body"]["blocks"].as_array_mut() {
                for b in blocks.iter_mut() {
                    if b["type"].as_str() == Some("text")
                        && b["text"]
                            .as_str()
                            .is_some_and(|t| t.len() > CONTINUED_TEXT_BYTES)
                    {
                        let t = b["text"].as_str().unwrap_or("");
                        b["text"] = json!(excerpt_utf8(t, 2 * EXCERPT_BYTES));
                        text_clipped = true;
                    }
                }
            }
        }
        let stored = payload_json.is_some() && has_stored_output(&candidate_item);
        let resolved = if stored {
            resolve_stored_continuation(
                conn,
                session,
                epoch,
                payload_json.as_deref().unwrap_or(""),
                candidate_item,
                output_blob.as_deref(),
                owner_json.as_deref(),
            )?
        } else {
            resolve_inline_continuation(
                conn,
                session,
                epoch,
                candidate_item,
                output_blob.as_deref(),
                owner_json.as_deref(),
            )?
        };
        let bytes =
            if payload_json.is_some() && !text_clipped && !stored && resolved.taken.is_none() {
                json_size
            } else {
                json_bytes(&resolved.item)
            };
        let cand = Candidate {
            item: resolved.item,
            taken: resolved.taken,
            bytes: bytes + 1,
            clipped: text_clipped || clipped_col == 1,
            role: priority_role,
            ordinal,
        };
        hydrated.insert(item_id, Some(cand.clone()));
        Ok(Some(cand))
    };

    let mut tail: Vec<Candidate> = Vec::new();
    let mut latest: HashMap<String, Option<Candidate>> = HashMap::new();
    let mut remaining = (budget.unwrap_or(usize::MAX / 2) as isize) - 1;
    let mut scanned = 0i64;
    let mut truncated = scan_limit <= 0;

    if !truncated {
        let sql = format!(
            "SELECT {handoff_columns} FROM journal_items AS items INDEXED BY journal_items_visible_position
             WHERE hidden=0 AND session_id=? AND epoch=? AND sequence>? AND owner_fence<? AND item_id<>?
             ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT ?"
        );
        let mut stmt = conn.prepare_cached(&sql)?;
        let mut rows = stmt.query(params![
            budget_sql,
            session,
            epoch,
            clear,
            before_fence,
            exclude_item_id,
            scan_limit
        ])?;
        while let Some(row) = rows.next()? {
            scanned += 1;
            let item_id = row.get::<_, String>(0)?;
            let ordinal = row.get::<_, i64>(1)?;
            let kind = row.get::<_, Option<String>>(2)?;
            let role = row.get::<_, Option<String>>(3)?;
            if kind.as_deref() == Some("status") || role.as_deref() == Some("reasoning") {
                continue;
            }
            let owner_json = row.get::<_, Option<String>>(4)?;
            let priority_role = row.get::<_, Option<String>>(5)?;
            let payload_json = row.get::<_, Option<String>>(6)?;
            let clipped_col = row.get::<_, i64>(7)?;
            let output_blob = match row.get_ref(8)? {
                ValueRef::Blob(b) => Some(b.to_vec()),
                _ => None,
            };
            if payload_json.is_none() {
                truncated = true;
                if let Some(ref pr) = priority_role {
                    latest.entry(pr.clone()).or_insert(None);
                    continue;
                }
                if !tail.is_empty() {
                    continue;
                }
            }
            let mut cand_opt = hydrate_row(
                &mut hydrated,
                item_id,
                ordinal,
                owner_json,
                priority_role,
                payload_json,
                clipped_col,
                output_blob,
            )?;
            if let Some(ref mut cand) = cand_opt {
                if (cand.bytes as isize) > remaining
                    && tail.is_empty()
                    && cand.item["body"]["kind"].as_str() != Some("message")
                    && fit_oversized_item_to_budget(&mut cand.item, (remaining - 1).max(0) as usize)
                {
                    cand.bytes = json_bytes(&cand.item) + 1;
                    cand.clipped = true;
                }
            }
            let Some(cand) = cand_opt.filter(|c| (c.bytes as isize) <= remaining) else {
                truncated = true;
                break;
            };
            remaining -= cand.bytes as isize;
            if cand.clipped {
                truncated = true;
            }
            if let Some(ref pr) = cand.role {
                latest
                    .entry(pr.clone())
                    .or_insert_with(|| Some(cand.clone()));
            }
            tail.push(cand);
        }
        if scanned >= scan_limit {
            truncated = true;
        }
    }

    let fetch_newest = |hydrated: &mut HashMap<String, Option<Candidate>>,
                        latest: &HashMap<String, Option<Candidate>>,
                        role: &str|
     -> Result<Option<Candidate>, ReadError> {
        if let Some(Some(c)) = latest.get(role) {
            return Ok(Some(c.clone()));
        }
        let id: Option<String> = if role == "user" {
            if has_delivered_prompts {
                conn.query_row(
                    "SELECT item_id FROM journal_delivered_prompts INDEXED BY journal_delivered_prompt_position
                     WHERE session_id=? AND epoch=? AND sequence>? AND owner_fence<? AND item_id<>?
                     ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1",
                    params![session, epoch, clear, before_fence, exclude_item_id],
                    |row| row.get(0),
                )
                .optional()?
            } else {
                None
            }
        } else {
            conn.query_row(
                "SELECT item_id FROM journal_items INDEXED BY journal_items_status_prose
                 WHERE hidden=0 AND root=1 AND message_role='assistant' AND command_entry=0 AND assistant_prose=1
                   AND session_id=? AND epoch=? AND sequence>? AND owner_fence<? AND item_id<>?
                 ORDER BY sequence DESC, sequence_index DESC, ordinal DESC LIMIT 1",
                params![session, epoch, clear, before_fence, exclude_item_id],
                |row| row.get(0),
            )
            .optional()?
        };
        let Some(id) = id else {
            return Ok(None);
        };
        if let Some(cached) = hydrated.get(&id) {
            return Ok(cached.clone());
        }
        let sql = format!(
            "SELECT {handoff_columns} FROM journal_items AS items WHERE session_id=? AND epoch=? AND item_id=?"
        );
        let row = conn
            .query_row(&sql, params![budget_sql, session, epoch, id], |row| {
                let output_blob = match row.get_ref(8)? {
                    ValueRef::Blob(b) => Some(b.to_vec()),
                    _ => None,
                };
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, i64>(7)?,
                    output_blob,
                ))
            })
            .optional()?;
        match row {
            Some((iid, ord, owner_j, prio, pay_j, clip, blob)) => {
                hydrate_row(hydrated, iid, ord, owner_j, prio, pay_j, clip, blob)
            }
            None => Ok(None),
        }
    };

    let selected: Vec<Candidate> = if truncated {
        let user_c = fetch_newest(&mut hydrated, &latest, "user")?;
        let asst_c = fetch_newest(&mut hydrated, &latest, "assistant")?;
        let mut sel: HashMap<String, Candidate> = HashMap::new();
        let mut rem = (budget.unwrap_or(usize::MAX / 2) as isize) - 1;
        let add = |sel: &mut HashMap<String, Candidate>,
                   rem: &mut isize,
                   cand: Option<Candidate>,
                   allowance: usize,
                   trim: bool| {
            let Some(cand) = cand else { return };
            let id = cand.item["itemId"].as_str().unwrap_or("").to_owned();
            if sel.contains_key(&id) {
                return;
            }
            let item = if cand.bytes <= allowance {
                Some((cand.item.clone(), cand.bytes))
            } else if trim {
                let mut cloned = cand.item.clone();
                if fit_oversized_item_to_budget(&mut cloned, allowance.saturating_sub(1))
                    && cloned["body"]["blocks"]
                        .as_array()
                        .is_none_or(|b| !b.is_empty())
                {
                    let bytes = json_bytes(&cloned) + 1;
                    Some((cloned, bytes))
                } else {
                    None
                }
            } else {
                None
            };
            if let Some((it, bytes)) = item {
                *rem -= bytes as isize;
                sel.insert(
                    id,
                    Candidate {
                        item: it,
                        taken: cand.taken,
                        bytes,
                        clipped: cand.clipped,
                        role: cand.role,
                        ordinal: cand.ordinal,
                    },
                );
            }
        };
        let rem_pos = rem.max(0) as usize;
        let user_allowance = match asst_c {
            Some(ref a) => (rem_pos.saturating_sub(a.bytes)).max(rem_pos / 2),
            None => rem_pos,
        };
        add(&mut sel, &mut rem, user_c, user_allowance, true);
        let asst_allow = rem.max(0) as usize;
        add(&mut sel, &mut rem, asst_c, asst_allow, true);
        for row in tail {
            let row_allow = rem.max(0) as usize;
            add(&mut sel, &mut rem, Some(row), row_allow, false);
        }
        let mut vals: Vec<Candidate> = sel.into_values().collect();
        vals.sort_by_key(|c| {
            (
                c.item["sequence"].as_i64().unwrap_or(0),
                c.item["sequenceIndex"].as_i64().unwrap_or(0),
                c.ordinal,
            )
        });
        vals
    } else {
        tail.into_iter().rev().collect()
    };

    let mut out_items = Vec::with_capacity(selected.len());
    let mut out_continued = Vec::new();
    for (idx, c) in selected.into_iter().enumerate() {
        if let Some((field, bytes)) = c.taken {
            let mut obj = serde_json::Map::new();
            obj.insert("index".to_owned(), json!(idx));
            obj.insert("itemId".to_owned(), c.item["itemId"].clone());
            if let Some(rev) = c.item.get("revision").filter(|v| !v.is_null()) {
                obj.insert("revision".to_owned(), rev.clone());
            }
            obj.insert("field".to_owned(), json!(field));
            obj.insert("bytes".to_owned(), json!(bytes));
            out_continued.push(Value::Object(obj));
        }
        out_items.push(c.item);
    }
    Ok((out_items, out_continued, truncated))
}

fn read_large_handoff_message(
    conn: &Connection,
    session: &str,
    epoch: &str,
    item_id: &str,
    budget: usize,
) -> Result<Option<Value>, ReadError> {
    let shell_raw: Option<String> = conn
        .query_row(
            "WITH envelope AS MATERIALIZED (
               SELECT json_remove(payload_json,'$.body.blocks') AS shell
               FROM journal_items WHERE session_id=? AND epoch=? AND item_id=?
             ) SELECT shell FROM envelope WHERE octet_length(shell)<=?",
            params![session, epoch, item_id, budget as i64],
            |row| row.get(0),
        )
        .optional()?;
    let Some(shell_raw) = shell_raw else {
        return Ok(None);
    };
    let mut shell = parse_json_str(&shell_raw)?;
    let room = budget.saturating_sub(shell_raw.len() + 12);
    let block_values = "SELECT json(tree.value) AS block, tree.value AS binary_block,
        json_extract(tree.value,'$.type') AS type,
        json_extract(tree.value,'$.text') AS prose,
        json_extract(tree.value,'$.url') AS url
      FROM journal_items AS items CROSS JOIN jsonb_each(items.payload_json,'$.body.blocks') AS tree
      WHERE items.session_id=? AND items.epoch=? AND items.item_id=? AND tree.type='object'";
    let useful = format!(
        "SELECT block, binary_block, type, prose, url,
           (type='image-ref' AND lower(substr(ltrim(url),1,5))='data:') AS inline_image
         FROM ({block_values}) WHERE type<>'text' OR trim(prose,?)<>''"
    );
    let (count, bytes, evidence, evidence_bytes, images, image_bytes): (i64, i64, i64, i64, i64, i64) =
        conn.query_row(
            &format!(
                "SELECT count(*) FILTER (WHERE type='text'),
                   COALESCE(sum(octet_length(block)+1) FILTER (WHERE type='text'), 0),
                   count(*) FILTER (WHERE type NOT IN ('text','image-ref')),
                   COALESCE(sum(octet_length(block)+1) FILTER (WHERE type NOT IN ('text','image-ref')), 0),
                   count(*) FILTER (WHERE type='image-ref'),
                   COALESCE(sum(CASE WHEN inline_image THEN coalesce(octet_length(json_extract(binary_block,'$.alt')),0) +
                     coalesce(octet_length(json_extract(binary_block,'$.path')),0) + 32
                     ELSE octet_length(block)+1 END) FILTER (WHERE type='image-ref'), 0)
                 FROM ({useful})"
            ),
            params![session, epoch, item_id, TEXT_WHITESPACE],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
        )?;
    let min_excerpt_bytes = json_bytes(&json!({ "type": "text", "text": "a" })) + 17;
    let split = (bytes as usize) > room;
    let block_budget = if split && count > 0 {
        (room / count as usize).max(min_excerpt_bytes)
    } else {
        room
    };
    let evidence_budget = if (evidence_bytes as usize) > room && evidence > 0 {
        room / evidence as usize
    } else {
        room
    };
    let image_budget = if (image_bytes as usize) > room && images > 0 {
        room / images as usize
    } else {
        room
    };
    let excerpt = ((block_budget.saturating_sub(8)) / 2).min(EXCERPT_BYTES);
    let mut blocks = Vec::new();
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT intact,
           CASE WHEN intact IS NULL AND type='text' THEN
             CASE WHEN octet_length(prose)<=? THEN prose
               ELSE CAST(substr(CAST(prose AS BLOB),1,?) AS TEXT)||char(10)||'…'||char(10)
                 ||CAST(substr(CAST(prose AS BLOB),?,?) AS TEXT) END
           END AS text,
           CASE WHEN intact IS NULL AND type='image-ref' AND octet_length(alt)<=? THEN alt END AS alt,
           CASE WHEN intact IS NULL AND type='image-ref' AND octet_length(path)<=? THEN path END AS path,
           CASE WHEN intact IS NULL AND type='image-ref' AND NOT inline_image
             AND octet_length(url)<=? THEN url END AS url
         FROM (SELECT CASE WHEN inline_image IS NOT TRUE
           AND octet_length(block)<=CASE type WHEN 'image-ref' THEN ? WHEN 'text' THEN ? ELSE ? END
           THEN block END AS intact,
           type, trim(prose,?) AS prose, url, inline_image,
           json_extract(binary_block,'$.alt') AS alt, json_extract(binary_block,'$.path') AS path
           FROM ({useful}) LIMIT -1 OFFSET 0)"
    ))?;
    let mut rows = stmt.query(params![
        block_budget as i64,
        excerpt as i64,
        -(excerpt as i64),
        excerpt as i64,
        image_budget as i64,
        image_budget as i64,
        image_budget as i64,
        image_budget as i64,
        block_budget as i64,
        evidence_budget as i64,
        TEXT_WHITESPACE,
        session,
        epoch,
        item_id,
        TEXT_WHITESPACE,
    ])?;
    while let Some(row) = rows.next()? {
        let intact: Option<String> = row.get(0)?;
        let text: Option<String> = row.get(1)?;
        let alt: Option<String> = row.get(2)?;
        let path: Option<String> = row.get(3)?;
        let url: Option<String> = row.get(4)?;
        if let Some(raw) = intact {
            blocks.push(parse_json_str(&raw)?);
        } else if let Some(t) = text {
            blocks.push(json!({ "type": "text", "text": t }));
        } else if alt.is_some() || path.is_some() || url.is_some() {
            let mut b = json!({ "type": "image-ref" });
            if let Some(a) = alt {
                b["alt"] = json!(a);
            }
            if let Some(p) = path {
                b["path"] = json!(p);
            }
            if let Some(u) = url {
                b["url"] = json!(u);
            }
            blocks.push(b);
        }
    }
    shell["body"]["blocks"] = json!(blocks);
    fit_oversized_item_to_budget(&mut shell, budget);
    let nonempty = shell["body"]["blocks"]
        .as_array()
        .is_some_and(|b| !b.is_empty());
    if nonempty && json_bytes(&shell) <= budget {
        Ok(Some(shell))
    } else {
        Ok(None)
    }
}

fn read_selected_item_submissions(
    conn: &Connection,
    session: &str,
    epoch: &str,
    clear: i64,
    boundary: &Value,
    items: &[Value],
) -> Result<Vec<Value>, ReadError> {
    if items.is_empty() {
        return Ok(Vec::new());
    }
    let exclude_sub = req_str(boundary, "excludeSubmission")?;
    let clear_clause = if clear > 0 {
        "AND s.accepted_sequence>?"
    } else {
        ""
    };
    let sql = format!(
        "SELECT s.payload_json, s.submitted_at, s.ordinal, s.message_id
         FROM json_each(?) AS wanted
         CROSS JOIN journal_submission_attempts s INDEXED BY journal_submission_item
         WHERE s.session_id=? AND s.epoch=? AND s.current=1 AND s.item_id=wanted.value
           {clear_clause} AND s.message_id<>?"
    );
    let mut item_ids = Vec::new();
    let mut seen = HashSet::new();
    for it in items {
        if let Some(id) = it["itemId"].as_str() {
            if seen.insert(id.to_owned()) {
                item_ids.push(id.to_owned());
            }
        }
    }
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut collected = Vec::new();
    for chunk in item_ids.chunks(PAGE) {
        let json_batch = serde_json::to_string(chunk).unwrap_or_else(|_| "[]".to_owned());
        let mut param_vals: Vec<rusqlite::types::Value> = vec![
            json_batch.into(),
            session.to_owned().into(),
            epoch.to_owned().into(),
        ];
        if clear > 0 {
            param_vals.push(clear.into());
        }
        param_vals.push(exclude_sub.to_owned().into());
        let mut rows = stmt.query(rusqlite::params_from_iter(param_vals))?;
        while let Some(row) = rows.next()? {
            collected.push((
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                parse_json_str(&row.get::<_, String>(0)?)?,
            ));
        }
    }
    collected.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    Ok(collected.into_iter().map(|r| r.3).collect())
}

fn read_all_continuation_submissions(
    conn: &Connection,
    session: &str,
    epoch: &str,
    clear: i64,
) -> Result<Vec<Value>, ReadError> {
    let mut submissions = Vec::new();
    let mut after: Option<(i64, i64, String)> = None;
    let clear_clause = if clear > 0 {
        "AND accepted_sequence>?"
    } else {
        ""
    };
    loop {
        let after_clause = if after.is_some() {
            "AND (submitted_at, ordinal, message_id)>(?, ?, ?)"
        } else {
            ""
        };
        let sql = format!(
            "SELECT payload_json, submitted_at, ordinal, message_id
             FROM journal_submission_attempts INDEXED BY journal_submission_order
             WHERE session_id=? AND epoch=? AND current=1 {clear_clause} {after_clause}
             ORDER BY submitted_at ASC, ordinal ASC, message_id ASC LIMIT ?"
        );
        let mut param_vals: Vec<rusqlite::types::Value> =
            vec![session.to_owned().into(), epoch.to_owned().into()];
        if clear > 0 {
            param_vals.push(clear.into());
        }
        if let Some((ref sat, ord, ref mid)) = after {
            param_vals.push((*sat).into());
            param_vals.push(ord.into());
            param_vals.push(mid.clone().into());
        }
        param_vals.push((PAGE as i64).into());
        let mut stmt = conn.prepare_cached(&sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(param_vals))?;
        let mut count = 0usize;
        let mut last = None;
        while let Some(row) = rows.next()? {
            let payload = parse_json_str(&row.get::<_, String>(0)?)?;
            let sat = row.get::<_, i64>(1)?;
            let ord = row.get::<_, i64>(2)?;
            let mid = row.get::<_, String>(3)?;
            last = Some((sat, ord, mid));
            count += 1;
            submissions.push(payload);
        }
        if count < PAGE {
            break;
        }
        after = last;
    }
    Ok(submissions)
}
