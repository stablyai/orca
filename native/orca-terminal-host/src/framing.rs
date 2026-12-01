use serde::Serialize;
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

pub const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_HELLO_LINE_BYTES: usize = 64 * 1024;
const EVENT_FRAME: u8 = 1;
const DATA_FRAME: u8 = 2;
const MAX_DATA_META_BYTES: usize = 0xffff;
const SHRINK_BUFFER_THRESHOLD: usize = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamFraming {
    Ndjson,
    BinaryV1,
}

/// Reads a single `\n`-terminated UTF-8 line up to `max_bytes`, preventing unbounded OOM allocation.
pub fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    max_bytes: usize,
) -> io::Result<Option<String>> {
    buf.clear();
    if buf.capacity() > SHRINK_BUFFER_THRESHOLD {
        buf.shrink_to(4096);
    }
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(None);
            }
            break;
        }
        if let Some(nl_pos) = available.iter().position(|&b| b == b'\n') {
            let take = nl_pos + 1;
            if buf.len() + take > max_bytes {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "NDJSON line exceeds maximum frame size",
                ));
            }
            buf.extend_from_slice(&available[..take]);
            reader.consume(take);
            break;
        }
        let chunk_len = available.len();
        if buf.len() + chunk_len > max_bytes {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "NDJSON line exceeds maximum frame size",
            ));
        }
        buf.extend_from_slice(available);
        reader.consume(chunk_len);
    }
    let line = std::str::from_utf8(buf)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?
        .to_string();
    Ok(Some(line))
}

pub fn write_ndjson_line<W: Write, T: Serialize>(writer: &mut W, value: &T) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(value)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    bytes.push(b'\n');
    writer.write_all(&bytes)?;
    writer.flush()
}

pub fn encode_stream_event(framing: StreamFraming, event: &Value) -> io::Result<Vec<u8>> {
    match framing {
        StreamFraming::Ndjson => {
            let mut bytes = serde_json::to_vec(event)
                .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
            if bytes.len() + 1 > MAX_FRAME_BYTES {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "NDJSON event frame exceeds max frame size",
                ));
            }
            bytes.push(b'\n');
            Ok(bytes)
        }
        StreamFraming::BinaryV1 => {
            let body = serde_json::to_vec(event)
                .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
            if body.len() > MAX_FRAME_BYTES {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "event frame exceeds max frame size",
                ));
            }
            let mut frame = Vec::with_capacity(5 + body.len());
            frame.push(EVENT_FRAME);
            frame.extend_from_slice(&(body.len() as u32).to_be_bytes());
            frame.extend_from_slice(&body);
            Ok(frame)
        }
    }
}

pub fn encode_stream_data(
    framing: StreamFraming,
    session_id: &str,
    data: &str,
    seq: u64,
    utf16_len: usize,
) -> io::Result<Vec<u8>> {
    match framing {
        StreamFraming::Ndjson => {
            let event = json!({
                "type": "event",
                "event": "data",
                "sessionId": session_id,
                "payload": {
                    "data": data,
                    "seq": seq,
                    "rawLength": utf16_len,
                    "sequenceChars": utf16_len
                }
            });
            encode_stream_event(StreamFraming::Ndjson, &event)
        }
        StreamFraming::BinaryV1 => {
            let meta = serde_json::to_vec(&json!({
                "type": "event",
                "event": "data",
                "sessionId": session_id,
                "payload": {
                    "seq": seq,
                    "rawLength": utf16_len,
                    "sequenceChars": utf16_len
                }
            }))
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
            if meta.len() > MAX_DATA_META_BYTES {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "stream data metadata exceeds u16::MAX",
                ));
            }
            let data_bytes = data.as_bytes();
            let body_len = 2 + meta.len() + data_bytes.len();
            if body_len > MAX_FRAME_BYTES {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "stream data frame exceeds max frame size",
                ));
            }
            let mut frame = Vec::with_capacity(5 + body_len);
            frame.push(DATA_FRAME);
            frame.extend_from_slice(&(body_len as u32).to_be_bytes());
            frame.extend_from_slice(&(meta.len() as u16).to_be_bytes());
            frame.extend_from_slice(&meta);
            frame.extend_from_slice(data_bytes);
            Ok(frame)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn binary_v1_data_frame_matches_wire_format() {
        let frame = encode_stream_data(StreamFraming::BinaryV1, "sess-1", "hello\r\n", 42, 7)
            .expect("encode");
        assert_eq!(frame[0], DATA_FRAME);
        let body_len = u32::from_be_bytes(frame[1..5].try_into().unwrap()) as usize;
        assert_eq!(frame.len(), 5 + body_len);
        let meta_len = u16::from_be_bytes(frame[5..7].try_into().unwrap()) as usize;
        let meta: Value = serde_json::from_slice(&frame[7..7 + meta_len]).unwrap();
        assert_eq!(meta["event"], "data");
        assert_eq!(meta["sessionId"], "sess-1");
        assert_eq!(meta["payload"]["seq"], 42);
        assert_eq!(meta["payload"]["rawLength"], 7);
        assert_eq!(meta["payload"]["sequenceChars"], 7);
        assert_eq!(&frame[7 + meta_len..], b"hello\r\n");
    }

    #[test]
    fn read_bounded_line_rejects_oversized_input() {
        let mut cursor = Cursor::new(vec![b'a'; 128]);
        let mut buf = Vec::new();
        let err = read_bounded_line(&mut cursor, &mut buf, 64).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
    }
}
