//! A finished program's final screen, bounded like the app's phone snapshots: the viewport plus at
//! most 1000 history rows, and 524288 UTF-8 bytes once JSON-escaped, metadata included.

use crate::protocol::TerminalSnapshot;
use serde_json::{json, Value};

pub const COMPLETED_OUTPUT_SCROLLBACK_ROWS: usize = 1000;
const COMPLETED_OUTPUT_BYTE_BUDGET: usize = 512 * 1024;
const METADATA_BYTE_ALLOWANCE: usize = 256;

fn json_escaped_len(text: &str) -> usize {
    let mut bytes = 2;
    for ch in text.chars() {
        bytes += match ch {
            '"' | '\\' | '\u{08}' | '\t' | '\n' | '\u{0c}' | '\r' => 2,
            c if (c as u32) < 0x20 => 6,
            c => c.len_utf8(),
        };
    }
    bytes
}

fn fits(text: &str) -> bool {
    json_escaped_len(text) + METADATA_BYTE_ALLOWANCE <= COMPLETED_OUTPUT_BYTE_BUDGET
}

/// Drops CSI, OSC, DCS-style strings and two-byte escapes, keeping the printed text.
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '\u{1b}' {
            out.push(ch);
            continue;
        }
        match chars.next() {
            Some('[') => {
                for c in chars.by_ref() {
                    if ('\u{40}'..='\u{7e}').contains(&c) {
                        break;
                    }
                }
            }
            Some(']' | 'P' | 'X' | '^' | '_') => {
                while let Some(c) = chars.next() {
                    if c == '\u{07}' {
                        break;
                    }
                    if c == '\u{1b}' && chars.peek() == Some(&'\\') {
                        chars.next();
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// The newest `budget` UTF-8 bytes of `text`, cut on a character boundary.
fn utf8_tail(text: &str, budget: usize) -> &str {
    if text.len() <= budget {
        return text;
    }
    let mut start = text.len() - budget;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

/// The last `rows` serialized rows of `text`, and whether earlier ones were dropped.
fn tail_rows(text: &str, rows: usize) -> (&str, bool) {
    if rows == 0 {
        return ("", !text.is_empty());
    }
    match text.rmatch_indices("\r\n").nth(rows) {
        Some((at, sep)) => (&text[at + sep.len()..], true),
        None => (text, false),
    }
}

/// The screen as one payload. The alternate screen's saved normal history isn't capped by the
/// serializer, so it is cut here to the same row limit.
fn screen_text(snapshot: &TerminalSnapshot, rows: usize) -> (String, bool) {
    let (history, cut) = if snapshot.modes.alternate_screen {
        tail_rows(&snapshot.scrollback_ansi, rows)
    } else {
        (snapshot.scrollback_ansi.as_str(), false)
    };
    let text = format!(
        "{}{}{}",
        history, snapshot.rehydrate_sequences, snapshot.snapshot_ansi
    );
    (text, cut)
}

/// Fewer history rows first, on the serializer's own row boundaries; a screen that still doesn't
/// fit keeps its newest plain text. Never empty when the screen had text.
pub fn fit_completed_output(mut read: impl FnMut(usize) -> TerminalSnapshot) -> Value {
    let mut rows = COMPLETED_OUTPUT_SCROLLBACK_ROWS;
    let mut snapshot = read(rows);
    let (mut data, cut) = screen_text(&snapshot, rows);
    let mut truncated = cut || snapshot.scrollback_lines > rows;
    while !fits(&data) && rows > 0 {
        rows /= 2;
        snapshot = read(rows);
        data = screen_text(&snapshot, rows).0;
        truncated = true;
    }
    if !fits(&data) {
        // Escapes can triple a plain line's size; the plain tail at a char boundary always fits.
        let plain = strip_ansi(&data);
        let mut budget = COMPLETED_OUTPUT_BYTE_BUDGET / 6 - METADATA_BYTE_ALLOWANCE;
        data = utf8_tail(&plain, budget).to_string();
        while !fits(&data) && budget > 1 {
            budget /= 2;
            data = utf8_tail(&plain, budget).to_string();
        }
        truncated = true;
    }
    json!({
        "data": data,
        "cols": snapshot.cols,
        "rows": snapshot.rows,
        "truncated": truncated,
    })
}

/// How a program ended, in the app's exit-cause shape: `exited` only with a status the owner
/// waited for, `signaled` with the number the status named, and otherwise an unavailable status.
pub fn program_exit_cause(status: Option<(i32, Option<&str>)>) -> Value {
    match status {
        Some((code, None)) => json!({ "kind": "exited", "exitCode": code }),
        Some((_, Some(name))) => match signal_number(name) {
            Some(signal) => json!({ "kind": "signaled", "signal": signal }),
            None => status_unavailable(),
        },
        None => status_unavailable(),
    }
}

fn status_unavailable() -> Value {
    json!({ "kind": "unknown", "reason": "host_status_unavailable" })
}

/// The terminal library reports a signal only by its strsignal() text; map it back exactly.
#[cfg(unix)]
fn signal_number(name: &str) -> Option<i32> {
    (1..65).find(|&n| {
        // SAFETY: strsignal returns null or a NUL-terminated string valid until the next call.
        let text = unsafe { libc::strsignal(n) };
        if text.is_null() {
            return false;
        }
        // SAFETY: non-null and NUL-terminated, read before any other strsignal call.
        let text = unsafe { std::ffi::CStr::from_ptr(text) };
        text.to_bytes() == name.as_bytes()
    })
}

#[cfg(windows)]
fn signal_number(_name: &str) -> Option<i32> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::emulator::HeadlessEmulator;

    #[test]
    fn keeps_a_small_screen_whole() {
        let mut emulator = HeadlessEmulator::new(80, 24, None);
        emulator.feed(b"\x1b[32mcode ABCD\x1b[0m\r\n");
        let out = fit_completed_output(|rows| emulator.get_snapshot(0, Some(rows)));
        assert!(out["data"].as_str().unwrap().contains("code ABCD"));
        assert_eq!(out["truncated"], false);
        assert_eq!(out["cols"], 80);
    }

    #[test]
    fn bounds_oversized_output_and_keeps_its_newest_text() {
        let mut emulator = HeadlessEmulator::new(200, 50, None);
        let line = format!("{}\r\n", "\u{1f433}\x1b[31mx\x1b[0m".repeat(60));
        for _ in 0..1600 {
            emulator.feed(line.as_bytes());
        }
        emulator.feed("LAST \u{1f433} LINE".as_bytes());
        let out = fit_completed_output(|rows| emulator.get_snapshot(0, Some(rows)));
        let data = out["data"].as_str().unwrap();
        assert!(data.contains("LAST \u{1f433} LINE"));
        assert_eq!(out["truncated"], true);
        assert!(serde_json::to_vec(&out).unwrap().len() <= COMPLETED_OUTPUT_BYTE_BUDGET);
    }

    #[test]
    fn caps_saved_history_behind_the_alternate_screen() {
        let mut emulator = HeadlessEmulator::new(80, 24, None);
        for i in 0..1500 {
            emulator.feed(format!("history-{i}\r\n").as_bytes());
        }
        emulator.feed(b"\x1b[?1049hRESULT");
        let out = fit_completed_output(|rows| emulator.get_snapshot(0, Some(rows)));
        let data = out["data"].as_str().unwrap();
        assert!(data.contains("RESULT"));
        assert!(data.contains("history-1499"));
        assert!(!data.contains("history-100\r\n"));
        assert_eq!(out["truncated"], true);
    }

    #[test]
    fn program_exit_cause_vouches_only_for_observed_status() {
        assert_eq!(program_exit_cause(Some((7, None))), json!({ "kind": "exited", "exitCode": 7 }));
        assert_eq!(program_exit_cause(Some((0, None))), json!({ "kind": "exited", "exitCode": 0 }));
        assert_eq!(
            program_exit_cause(None),
            json!({ "kind": "unknown", "reason": "host_status_unavailable" })
        );
        #[cfg(unix)]
        {
            // SAFETY: as in signal_number.
            let name = unsafe { std::ffi::CStr::from_ptr(libc::strsignal(libc::SIGTERM)) }
                .to_string_lossy()
                .into_owned();
            assert_eq!(
                program_exit_cause(Some((1, Some(&name)))),
                json!({ "kind": "signaled", "signal": libc::SIGTERM })
            );
        }
    }

    #[test]
    fn plain_tail_never_splits_a_character_or_an_escape() {
        let text = format!("\x1b]0;title\x07{}\x1b[1mend", "\u{e9}".repeat(10));
        let plain = strip_ansi(&text);
        assert_eq!(plain, format!("{}end", "\u{e9}".repeat(10)));
        assert_eq!(utf8_tail(&plain, 4), "end");
        assert_eq!(utf8_tail(&plain, 5), "\u{e9}end");
    }
}
