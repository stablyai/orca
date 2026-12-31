use crate::protocol::{NdjsonEmitter, WatcherToHostMessage};
use std::io::{self, BufRead};

pub(super) fn read_bounded_stdin_line<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    max_bytes: usize,
) -> io::Result<Option<Result<String, String>>> {
    buf.clear();
    let mut oversized = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if buf.is_empty() && !oversized {
                return Ok(None);
            }
            break;
        }
        if let Some(nl) = available.iter().position(|&b| b == b'\n') {
            if !oversized && buf.len().saturating_add(nl) <= max_bytes {
                buf.extend_from_slice(&available[..nl]);
            } else {
                oversized = true;
            }
            reader.consume(nl + 1);
            break;
        }
        if !oversized && buf.len().saturating_add(available.len()) <= max_bytes {
            buf.extend_from_slice(available);
        } else {
            oversized = true;
        }
        let len = available.len();
        reader.consume(len);
    }
    if oversized {
        return Ok(Some(Err(format!(
            "stdin line exceeds maximum length of {max_bytes} bytes"
        ))));
    }
    if buf.ends_with(b"\r") {
        buf.pop();
    }
    match String::from_utf8(std::mem::take(buf)) {
        Ok(s) => Ok(Some(Ok(s))),
        Err(err) => Ok(Some(Err(format!("invalid UTF-8 in stdin line: {err}")))),
    }
}

/// Fallback ASCII top-level field extractor for malformed JSON frames (e.g. lone UTF-16 surrogates
/// in `dir` that cause `serde_json::from_str::<Value>` itself to fail) so correlated failures still
/// reply without ever matching nested object keys.
fn extract_raw_op_and_id(raw: &str) -> Option<(String, u64)> {
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    let mut depth = 0i32;
    let mut op: Option<String> = None;
    let mut id: Option<u64> = None;
    while i < bytes.len() {
        match bytes[i] {
            b'{' | b'[' => {
                depth += 1;
                i += 1;
            }
            b'}' | b']' => {
                depth -= 1;
                i += 1;
            }
            b'"' => {
                let start = i + 1;
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == b'\\' {
                        i = (i + 2).min(bytes.len());
                        continue;
                    }
                    if bytes[i] == b'"' {
                        break;
                    }
                    i += 1;
                }
                let end = i;
                if i < bytes.len() {
                    i += 1;
                }
                if depth == 1 {
                    let key = &raw[start..end];
                    let mut j = i;
                    while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    if j < bytes.len() && bytes[j] == b':' {
                        j += 1;
                        while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                            j += 1;
                        }
                        if key == "op" && op.is_none() && j < bytes.len() && bytes[j] == b'"' {
                            let val_start = j + 1;
                            let mut k = val_start;
                            while k < bytes.len() && bytes[k] != b'"' {
                                if bytes[k] == b'\\' {
                                    k = (k + 2).min(bytes.len());
                                    continue;
                                }
                                k += 1;
                            }
                            if k < bytes.len() {
                                op = Some(raw[val_start..k].to_string());
                                i = k + 1;
                            }
                        } else if key == "id" && id.is_none() {
                            let mut k = j;
                            while k < bytes.len() && bytes[k].is_ascii_digit() {
                                k += 1;
                            }
                            if k > j {
                                if let Ok(parsed) = raw[j..k].parse::<u64>() {
                                    id = Some(parsed);
                                    i = k;
                                }
                            }
                        }
                    }
                }
            }
            _ => {
                i += 1;
            }
        }
        if op.is_some() && id.is_some() {
            break;
        }
    }
    Some((op?, id?))
}

pub(super) fn reply_to_unparsed_request(raw: &str, err_msg: &str, emitter: &NdjsonEmitter) {
    let parsed_pair = serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|val| {
            let id = val.get("id").and_then(serde_json::Value::as_u64)?;
            let op = val.get("op").and_then(serde_json::Value::as_str)?.to_string();
            Some((op, id))
        })
        .or_else(|| extract_raw_op_and_id(raw));
    let Some((op, id)) = parsed_pair else {
        return;
    };
    match op.as_str() {
        "subscribe" => {
            emitter.emit(&WatcherToHostMessage::SubscribeFailed {
                id,
                message: format!("Invalid subscribe message: {err_msg}"),
            });
        }
        "unsubscribe" => {
            // Never acknowledge a malformed unsubscribe as `unsubscribed` without tearing down the watch.
            emitter.emit(&WatcherToHostMessage::UnsubscribeFailed {
                id,
                message: format!("Invalid unsubscribe message: {err_msg}"),
            });
        }
        "cancel-subscribe" => {
            emitter.emit(&WatcherToHostMessage::CancelRequiresRestart { id });
        }
        _ => {}
    }
}
