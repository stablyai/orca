use serde::Serialize;
use std::io::{self, Read, Write};

pub const MAX_FRAME_PAYLOAD_BYTES: usize = 16 * 1024 * 1024;

pub const KIND_CMD_JSON: u8 = 0x01;
pub const KIND_CMD_WRITE: u8 = 0x02;
pub const KIND_CMD_FENCED_WRITE: u8 = 0x03;

pub const KIND_EVT_JSON: u8 = 0x81;
pub const KIND_EVT_DATA: u8 = 0x82;

pub struct Frame {
    pub kind: u8,
    pub payload: Vec<u8>,
}

/// Reads one length-prefixed binary frame: `[u32 BE payload_len][u8 kind][payload]`.
/// Returns `Ok(None)` on clean EOF at a frame boundary.
pub fn read_frame<R: Read>(reader: &mut R) -> io::Result<Option<Frame>> {
    let mut header = [0u8; 5];
    let mut filled = 0usize;
    while filled < header.len() {
        match reader.read(&mut header[filled..]) {
            Ok(0) => {
                if filled == 0 {
                    return Ok(None);
                }
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "truncated frame header",
                ));
            }
            Ok(n) => filled += n,
            Err(ref err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        }
    }
    let len = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
    let kind = header[4];
    if len > MAX_FRAME_PAYLOAD_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("frame payload {len} exceeds maximum {MAX_FRAME_PAYLOAD_BYTES}"),
        ));
    }
    let mut payload = vec![0u8; len];
    reader.read_exact(&mut payload)?;
    Ok(Some(Frame { kind, payload }))
}

pub fn write_raw_frame_buffered<W: Write>(
    writer: &mut W,
    kind: u8,
    payload: &[u8],
) -> io::Result<()> {
    let len = u32::try_from(payload.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "frame payload exceeds u32"))?;
    let mut header = [0u8; 5];
    header[..4].copy_from_slice(&len.to_be_bytes());
    header[4] = kind;
    writer.write_all(&header)?;
    writer.write_all(payload)
}

pub fn write_json_frame_buffered<W: Write, T: Serialize>(
    writer: &mut W,
    value: &T,
) -> io::Result<()> {
    let bytes = serde_json::to_vec(value)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    write_raw_frame_buffered(writer, KIND_EVT_JSON, &bytes)
}

pub fn write_json_frame<W: Write, T: Serialize>(writer: &mut W, value: &T) -> io::Result<()> {
    write_json_frame_buffered(writer, value)?;
    writer.flush()
}

/// Writes an `EVT_DATA` binary frame without flushing: `[u32 BE pty_id][i32 BE fg_pgid][raw bytes]`.
pub fn write_data_frame_buffered<W: Write>(
    writer: &mut W,
    pty_id: u32,
    fg_pgid: i32,
    data: &[u8],
) -> io::Result<()> {
    let payload_len = data
        .len()
        .checked_add(8)
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "data frame overflow"))?;
    // A slice avoids out-of-line array indexing on each PTY read in size-optimized builds.
    let prefix: &mut [u8] = &mut [0; 13];
    prefix[0..4].copy_from_slice(&payload_len.to_be_bytes());
    prefix[4] = KIND_EVT_DATA;
    prefix[5..9].copy_from_slice(&pty_id.to_be_bytes());
    prefix[9..13].copy_from_slice(&fg_pgid.to_be_bytes());
    writer.write_all(prefix)?;
    writer.write_all(data)
}

/// Writes an `EVT_DATA` binary frame: `[u32 BE pty_id][i32 BE fg_pgid][raw bytes]`.
pub fn write_data_frame<W: Write>(
    writer: &mut W,
    pty_id: u32,
    fg_pgid: i32,
    data: &[u8],
) -> io::Result<()> {
    write_data_frame_buffered(writer, pty_id, fg_pgid, data)?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn round_trips_json_and_data_frames() {
        let mut buf = Vec::new();
        write_json_frame(&mut buf, &serde_json::json!({ "ok": true, "id": 7 })).unwrap();
        write_data_frame(&mut buf, 42, 1234, b"hello \xf0\x9f\x90\xb3").unwrap();

        let mut cursor = Cursor::new(buf);
        let f1 = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(f1.kind, KIND_EVT_JSON);
        let parsed: serde_json::Value = serde_json::from_slice(&f1.payload).unwrap();
        assert_eq!(parsed["id"], 7);

        let f2 = read_frame(&mut cursor).unwrap().unwrap();
        assert_eq!(f2.kind, KIND_EVT_DATA);
        assert_eq!(u32::from_be_bytes(f2.payload[0..4].try_into().unwrap()), 42);
        assert_eq!(
            i32::from_be_bytes(f2.payload[4..8].try_into().unwrap()),
            1234
        );
        assert_eq!(&f2.payload[8..], b"hello \xf0\x9f\x90\xb3");

        assert!(read_frame(&mut cursor).unwrap().is_none());
    }

    #[test]
    fn rejects_oversized_and_truncated_frames() {
        let mut oversized = ((MAX_FRAME_PAYLOAD_BYTES as u32) + 1).to_be_bytes().to_vec();
        oversized.push(KIND_CMD_JSON);
        let err = read_frame(&mut Cursor::new(oversized)).err().unwrap();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);

        let truncated = vec![0u8, 0, 0, 10, KIND_CMD_JSON, 1, 2];
        let err = read_frame(&mut Cursor::new(truncated)).err().unwrap();
        assert_eq!(err.kind(), io::ErrorKind::UnexpectedEof);
    }
}
