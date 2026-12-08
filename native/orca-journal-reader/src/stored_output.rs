use crate::ipc::ReadError;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::io::Read;

const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;
const MAX_READER_BYTES: usize = 16 * 1024 * 1024;
const MAX_RECORD_BYTES: usize = 512 * 1024;

pub fn prepare(conn: &Connection, rowid: i64) -> Result<Value, ReadError> {
    let skip = || json!({ "kind": "stored-output-prepared", "rowid": rowid, "action": "skip" });
    let mut columns = conn.prepare_cached("SELECT name FROM pragma_table_info('journal_items')")?;
    let columns = columns
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut record_bytes = (32 + 9 * columns.len()).to_string();
    for column in columns {
        record_bytes.push_str(&format!(
            " + COALESCE(octet_length(\"{}\"),0)",
            column.replace('"', "\"\"")
        ));
    }
    let header = conn
        .query_row(
            &format!(
            "SELECT session_id,epoch,item_id,revision,kind,lifecycle_state,wire_version,wire_bytes,
             octet_length(output_blob),octet_length(payload_json),({record_bytes})
             FROM journal_items WHERE rowid=?"
        ),
            [rowid],
            |row| {
                Ok(Header {
                    session: row.get(0)?,
                    epoch: row.get(1)?,
                    item: row.get(2)?,
                    revision: row.get(3)?,
                    kind: row.get(4)?,
                    lifecycle: row.get(5)?,
                    wire_version: row.get(6)?,
                    wire_bytes: row.get::<_, Option<i64>>(7)?.map(|n| n as usize),
                    blob_bytes: row.get::<_, Option<i64>>(8)?.map(|n| n as usize),
                    payload_bytes: row.get::<_, i64>(9)? as usize,
                    record_bytes: row.get::<_, i64>(10)? as usize,
                })
            },
        )
        .optional()?;
    let Some(header) = header else {
        return Ok(skip());
    };
    if !matches!(header.kind.as_deref(), Some("tool-call" | "diff"))
        || !matches!(header.wire_version, None | Some(-1 | 1))
        || (header.blob_bytes.is_none()
            && (header.lifecycle.as_deref() == Some("running")
                || header.payload_bytes > MAX_READER_BYTES
                || (header.kind.as_deref() == Some("diff")
                    && header.payload_bytes > MAX_TEXT_BYTES * 2)))
    {
        return Ok(skip());
    }

    let raw: String = match conn.query_row(
        "SELECT payload_json FROM journal_items WHERE rowid=?",
        [rowid],
        |row| row.get(0),
    ) {
        Ok(raw) => raw,
        Err(_) => return Ok(skip()),
    };
    let Ok(mut item) = serde_json::from_str::<Value>(&raw) else {
        return Ok(skip());
    };
    let field = match item["body"]["kind"].as_str() {
        Some("tool-call") => "output",
        Some("diff") => "patch",
        _ => return Ok(skip()),
    };
    let running = field == "output" && item["body"]["state"] == "running";
    let payload = &item["body"][field];
    let (Some(head), Some(byte_length)) =
        (payload["head"].as_str(), payload["byteLength"].as_u64())
    else {
        return Ok(skip());
    };
    let Some(truncated) = payload["truncated"].as_bool() else {
        return Ok(skip());
    };
    let marker = &payload["stored"];
    let stored_truncated = marker["truncated"].as_bool();
    let (blob, restored_truncated, json_bytes) = if header.blob_bytes.is_none() {
        if stored_truncated.is_some()
            || running
            || !(512..=MAX_TEXT_BYTES).contains(&head.len())
            || head.len() as u64 > byte_length
            || (!truncated && head.len() as u64 != byte_length)
        {
            return Ok(skip());
        }
        let text = serde_json::to_vec(head).map_err(|_| ReadError::Unsupported)?;
        let Some(blob) = compress(&text) else {
            return Ok(skip());
        };
        if blob.len() * 5 > head.len() * 4 {
            return Ok(skip());
        }
        (Some(blob), truncated, json!(text.len()))
    } else {
        let Some(stored_truncated) = stored_truncated else {
            return Ok(skip());
        };
        if head.is_empty() {
            return Ok(skip());
        }
        let blob: Vec<u8> = match conn.query_row(
            "SELECT output_blob FROM journal_items WHERE rowid=?",
            [rowid],
            |row| row.get(0),
        ) {
            Ok(blob) => blob,
            Err(_) => return Ok(skip()),
        };
        let Some(text) = restore(&blob, byte_length, stored_truncated) else {
            return Ok(skip());
        };
        let json_bytes = if marker["jsonBytes"].is_number() {
            marker["jsonBytes"].clone()
        } else {
            json!(serde_json::to_vec(&text)
                .map_err(|_| ReadError::Unsupported)?
                .len())
        };
        (None, stored_truncated, json_bytes)
    };
    let mut replacement = json!({ "head": "", "byteLength": byte_length });
    if let Some(digest) = payload.get("digest") {
        replacement["digest"] = digest.clone();
    }
    replacement["truncated"] = json!(true);
    replacement["stored"] = json!({ "truncated": restored_truncated, "jsonBytes": json_bytes });
    item["body"][field] = replacement;
    let payload_json = item.to_string();
    let retained = header.record_bytes.saturating_sub(header.payload_bytes);
    let blob_len = blob.as_ref().map_or(0, Vec::len);
    if retained
        .saturating_add(payload_json.len())
        .saturating_add(blob_len)
        > MAX_RECORD_BYTES
    {
        return Ok(skip());
    }
    let wire_bytes = if blob.is_some() && header.wire_version.is_some() {
        header.wire_bytes.or(Some(raw.len()))
    } else {
        None
    };
    let output_blob = blob.map(|bytes| {
        bytes
            .into_iter()
            .enumerate()
            .map(|(index, byte)| (index.to_string(), json!(byte)))
            .collect::<Map<_, _>>()
    });
    Ok(json!({
        "kind": "stored-output-prepared", "rowid": rowid, "action": "update",
        "sessionId": header.session, "epoch": header.epoch, "itemId": header.item,
        "revision": header.revision, "payloadJson": payload_json, "wireVersion": header.wire_version,
        "wireBytes": wire_bytes, "outputBlob": output_blob
    }))
}

struct Header {
    session: String,
    epoch: String,
    item: String,
    revision: i64,
    kind: Option<String>,
    lifecycle: Option<String>,
    wire_version: Option<i64>,
    wire_bytes: Option<usize>,
    blob_bytes: Option<usize>,
    payload_bytes: usize,
    record_bytes: usize,
}

fn compress(text: &[u8]) -> Option<Vec<u8>> {
    let mut compressor = zstd::bulk::Compressor::new(3).ok()?;
    compressor.include_checksum(true).ok()?;
    let frame = compressor.compress(text).ok()?;
    let mut blob = Vec::with_capacity(frame.len() + 1);
    blob.push(1);
    blob.extend(frame);
    Some(blob)
}

fn restore(blob: &[u8], byte_length: u64, truncated: bool) -> Option<String> {
    let (1, frame) = blob.split_first()? else {
        return None;
    };
    let limit = byte_length.checked_mul(6)?.checked_add(64)?;
    let mut json = Vec::new();
    zstd::stream::read::Decoder::new(frame)
        .ok()?
        .take(limit.checked_add(1)?)
        .read_to_end(&mut json)
        .ok()?;
    if json.len() as u64 > limit {
        return None;
    }
    let text: String = serde_json::from_slice(&json).ok()?;
    (truncated || text.len() as u64 == byte_length).then_some(text)
}
