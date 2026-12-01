use serde::Serialize;
use serde_json::{json, Value};
use std::io::{self, Write};

pub const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
const EVENT_FRAME: u8 = 1;
const DATA_FRAME: u8 = 2;
const MAX_DATA_META_BYTES: usize = 0xffff;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamFraming {
    Ndjson,
    BinaryV1,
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
    raw_length: usize,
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
                    "rawLength": raw_length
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
                    "rawLength": raw_length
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
        assert_eq!(&frame[7 + meta_len..], b"hello\r\n");
    }
}
