//! Streaming VT sequence filter and startup write queue used on Windows ConPTY to:
//! 1. Detect the child's first visible output while ignoring ConPTY's own startup framing
//!    (CSI, OSC window titles including UTF-8 titles, DCS/PM/APC/SOS, 2-byte ESC, UTF-8 BOM,
//!    and C0/C1 controls).
//! 2. Recognize terminal query replies (DA1/DA2/DA3, CPR, DECRQM, DSR, XTWINOPS, focus,
//!    Kitty keyboard/graphics, DCS XTVERSION/DECRQSS/XTGETTCAP, OSC color/7501 replies)
//!    that must bypass deferred startup Ctrl+C writes so ConPTY and probing tools never stall.
//! 3. Manage O(1) startup write ordering, priority SIGINT preemption without splitting in-flight
//!    query replies, 8 KiB write slicing, and separate query/control headroom admission.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

#[cfg_attr(not(windows), allow(dead_code))]
pub const WINDOWS_STARTUP_CTRL_C_GRACE: Duration = Duration::from_secs(5);

/// Brief settle window after the first visible output byte so shells that print a banner
/// immediately before binding their console Ctrl+C handler (such as `pwsh` `DisplayBanner`
/// before `BindBreakHandler`) finish installing the handler before deferred `0x03` flushes.
#[cfg_attr(not(windows), allow(dead_code))]
pub const WINDOWS_STARTUP_POST_VISIBLE_SETTLE: Duration = Duration::from_millis(100);

#[cfg_attr(not(windows), allow(dead_code))]
pub const WINDOWS_WRITE_SLICE_BYTES: usize = 8 * 1024;

/// Maximum length of a single startup query reply write eligible for bypass.
/// Bounded to the 64 KiB RPC write chunk size so coalesced 256-color OSC 4 bursts fit in one frame.
#[cfg_attr(not(windows), allow(dead_code))]
pub const MAX_STARTUP_QUERY_REPLY_BYTES: usize = 64 * 1024;

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum VtScanState {
    #[default]
    Normal,
    Bom1,
    Bom2,
    Utf8C1Lead,
    Esc,
    EscIntermediate,
    Csi,
    CsiC2,
    Osc,
    OscEsc,
    OscC2,
    StringSeq,
    StringSeqEsc,
    StringSeqC2,
}

/// Stateful streaming scanner that returns `true` once any visible non-whitespace character
/// appears outside ANSI/ECMA-48 escape sequences (CSI, OSC, DCS/PM/APC/SOS, 2-byte ESC,
/// 8-bit/UTF-8 C1 controls, and UTF-8 BOM).
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Default)]
pub struct StartupVisibleOutputScanner {
    state: VtScanState,
    /// State to restore after an ignored UTF-8 BOM (`Normal`, `Esc`, or `EscIntermediate`).
    bom_return: VtScanState,
    /// Remaining UTF-8 continuation bytes inside CSI/OSC/StringSeq so bytes like `0x9C`
    /// in UTF-8 characters (`Ü` = `C3 9C`, `М` = `D0 9C`) are never mistaken for C1 ST.
    utf8_remaining: u8,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl StartupVisibleOutputScanner {
    pub fn feed(&mut self, bytes: &[u8]) -> bool {
        for &b in bytes {
            if self.step(b) {
                return true;
            }
        }
        false
    }

    fn step(&mut self, b: u8) -> bool {
        match self.state {
            VtScanState::Normal => self.step_normal(b),
            VtScanState::Bom1 => {
                if b == 0xBB {
                    self.state = VtScanState::Bom2;
                    false
                } else if self.bom_return == VtScanState::Normal {
                    self.state = VtScanState::Normal;
                    true
                } else {
                    self.state = VtScanState::Normal;
                    self.step_normal(b)
                }
            }
            VtScanState::Bom2 => {
                let ret = self.bom_return;
                if b == 0xBF {
                    self.state = ret;
                    false
                } else if ret == VtScanState::Normal {
                    self.state = VtScanState::Normal;
                    true
                } else {
                    self.state = VtScanState::Normal;
                    self.step_normal(b)
                }
            }
            VtScanState::Utf8C1Lead => match b {
                // UTF-8 C1 controls U+0080..=U+009F and NBSP U+00A0.
                0x9B => {
                    self.state = VtScanState::Csi;
                    self.utf8_remaining = 0;
                    false
                }
                0x9D => {
                    self.state = VtScanState::Osc;
                    self.utf8_remaining = 0;
                    false
                }
                0x90 | 0x98 | 0x9E | 0x9F => {
                    self.state = VtScanState::StringSeq;
                    self.utf8_remaining = 0;
                    false
                }
                0x80..=0xA0 => {
                    self.state = VtScanState::Normal;
                    false
                }
                _ => {
                    self.state = VtScanState::Normal;
                    true
                }
            },
            VtScanState::Esc => {
                self.step_esc(b);
                false
            }
            VtScanState::EscIntermediate => {
                match b {
                    0x20..=0x2F => {}
                    0x1B => self.state = VtScanState::Esc,
                    0x18 | 0x1A => self.state = VtScanState::Normal,
                    // VT500/ECMA-48: C0 controls and DEL inside ESC do not terminate the sequence.
                    0x00..=0x17 | 0x19 | 0x1C..=0x1F | 0x7F => {}
                    0x30..=0x7E => self.state = VtScanState::Normal,
                    _ => self.step_c1_or_normal(b),
                }
                false
            }
            VtScanState::Csi => {
                self.step_csi(b);
                false
            }
            VtScanState::CsiC2 => {
                self.step_c2_inside(b, VtScanState::Csi);
                false
            }
            VtScanState::Osc => {
                self.step_osc(b);
                false
            }
            VtScanState::OscEsc => {
                if b == b'\\' {
                    self.state = VtScanState::Normal;
                } else {
                    self.step_esc(b);
                }
                false
            }
            VtScanState::OscC2 => {
                self.step_c2_inside(b, VtScanState::Osc);
                false
            }
            VtScanState::StringSeq => {
                self.step_string_seq(b);
                false
            }
            VtScanState::StringSeqEsc => {
                if b == b'\\' {
                    self.state = VtScanState::Normal;
                } else {
                    self.step_esc(b);
                }
                false
            }
            VtScanState::StringSeqC2 => {
                self.step_c2_inside(b, VtScanState::StringSeq);
                false
            }
        }
    }

    fn consume_utf8_cont(&mut self, b: u8) -> bool {
        if self.utf8_remaining > 0 {
            if (b & 0xC0) == 0x80 {
                self.utf8_remaining -= 1;
                return true;
            }
            self.utf8_remaining = 0;
        }
        false
    }

    fn record_utf8_lead(&mut self, b: u8) -> bool {
        match b {
            0xC3..=0xDF => {
                self.utf8_remaining = 1;
                true
            }
            0xE0..=0xEF => {
                self.utf8_remaining = 2;
                true
            }
            0xF0..=0xF7 => {
                self.utf8_remaining = 3;
                true
            }
            _ => false,
        }
    }

    fn step_csi(&mut self, b: u8) {
        if self.consume_utf8_cont(b) {
            return;
        }
        if self.record_utf8_lead(b) {
            return;
        }
        match b {
            0x40..=0x7E | 0x18 | 0x1A => self.state = VtScanState::Normal,
            0x1B => self.state = VtScanState::Esc,
            0xC2 => self.state = VtScanState::CsiC2,
            0x9B => self.state = VtScanState::Csi,
            0x9D => self.state = VtScanState::Osc,
            0x90 | 0x98 | 0x9E | 0x9F => self.state = VtScanState::StringSeq,
            // VT500: all other C1 controls (IND, NEL, ST, etc.) exit CSI to Normal.
            0x80..=0x9F => self.state = VtScanState::Normal,
            _ => {}
        }
    }

    fn step_osc(&mut self, b: u8) {
        if self.consume_utf8_cont(b) {
            return;
        }
        if self.record_utf8_lead(b) {
            return;
        }
        match b {
            0x07 | 0x18 | 0x1A => self.state = VtScanState::Normal,
            0x1B => self.state = VtScanState::OscEsc,
            0xC2 => self.state = VtScanState::OscC2,
            0x9B => self.state = VtScanState::Csi,
            0x9D => self.state = VtScanState::Osc,
            0x90 | 0x98 | 0x9E | 0x9F => self.state = VtScanState::StringSeq,
            // VT500: all other C1 controls (IND, NEL, ST, etc.) exit OSC to Normal.
            0x80..=0x9F => self.state = VtScanState::Normal,
            _ => {}
        }
    }

    fn step_string_seq(&mut self, b: u8) {
        if self.consume_utf8_cont(b) {
            return;
        }
        if self.record_utf8_lead(b) {
            return;
        }
        match b {
            0x18 | 0x1A => self.state = VtScanState::Normal,
            0x1B => self.state = VtScanState::StringSeqEsc,
            0xC2 => self.state = VtScanState::StringSeqC2,
            0x9B => self.state = VtScanState::Csi,
            0x9D => self.state = VtScanState::Osc,
            0x90 | 0x98 | 0x9E | 0x9F => self.state = VtScanState::StringSeq,
            // VT500: all other C1 controls (IND, NEL, ST, etc.) exit string to Normal.
            0x80..=0x9F => self.state = VtScanState::Normal,
            _ => {}
        }
    }

    fn step_c2_inside(&mut self, b: u8, parent: VtScanState) {
        match b {
            0x9B => self.state = VtScanState::Csi,
            0x9D => self.state = VtScanState::Osc,
            0x90 | 0x98 | 0x9E | 0x9F => self.state = VtScanState::StringSeq,
            // VT500: UTF-8 C1 controls (IND, NEL, ST, etc.) exit to Normal.
            0x80..=0x9F => self.state = VtScanState::Normal,
            // Valid 2-byte UTF-8 U+00A0..=U+00BF remains inside parent sequence.
            0xA0..=0xBF => self.state = parent,
            _ => {
                // Invalid UTF-8 after 0xC2: return to parent and re-process `b` so terminators
                // like ESC, BEL, or CSI final bytes are never swallowed.
                self.state = parent;
                match parent {
                    VtScanState::Csi => self.step_csi(b),
                    VtScanState::Osc => self.step_osc(b),
                    VtScanState::StringSeq => self.step_string_seq(b),
                    _ => {}
                }
            }
        }
    }

    fn step_normal(&mut self, b: u8) -> bool {
        match b {
            0x1B => {
                self.state = VtScanState::Esc;
                false
            }
            0xEF => {
                self.bom_return = VtScanState::Normal;
                self.state = VtScanState::Bom1;
                false
            }
            0xC2 => {
                self.state = VtScanState::Utf8C1Lead;
                false
            }
            // Raw 8-bit C1 controls.
            0x9B => {
                self.state = VtScanState::Csi;
                self.utf8_remaining = 0;
                false
            }
            0x9D => {
                self.state = VtScanState::Osc;
                self.utf8_remaining = 0;
                false
            }
            0x90 | 0x98 | 0x9E | 0x9F => {
                self.state = VtScanState::StringSeq;
                self.utf8_remaining = 0;
                false
            }
            0x80..=0x9F => false,
            // Printable ASCII (excluding space/DEL) and non-C1 UTF-8 lead bytes.
            0x21..=0x7E | 0xA0..=0xFF => true,
            _ => false,
        }
    }

    fn step_esc(&mut self, b: u8) {
        self.utf8_remaining = 0;
        match b {
            b'[' => self.state = VtScanState::Csi,
            b']' => self.state = VtScanState::Osc,
            b'P' | b'X' | b'^' | b'_' => self.state = VtScanState::StringSeq,
            0x20..=0x2F => self.state = VtScanState::EscIntermediate,
            0x1B => self.state = VtScanState::Esc,
            0x18 | 0x1A => self.state = VtScanState::Normal,
            // VT500/ECMA-48: C0 controls and DEL inside ESC are ignored without leaving ESC.
            0x00..=0x17 | 0x19 | 0x1C..=0x1F | 0x7F => {}
            0x30..=0x7E => self.state = VtScanState::Normal,
            _ => self.step_c1_or_normal(b),
        }
    }

    fn step_c1_or_normal(&mut self, b: u8) {
        self.utf8_remaining = 0;
        let prev = self.state;
        self.state = match b {
            0xEF => {
                self.bom_return = prev;
                VtScanState::Bom1
            }
            0xC2 => VtScanState::Utf8C1Lead,
            0x9B => VtScanState::Csi,
            0x9D => VtScanState::Osc,
            0x90 | 0x98 | 0x9E | 0x9F => VtScanState::StringSeq,
            _ => VtScanState::Normal,
        };
    }
}

fn is_ascii_digits(bytes: &[u8]) -> bool {
    !bytes.is_empty() && bytes.iter().all(u8::is_ascii_digit)
}

fn is_non_empty_digit_segments(bytes: &[u8]) -> bool {
    !bytes.is_empty() && bytes.split(|&b| b == b';').all(is_ascii_digits)
}

fn parse_two_non_negative_ints(bytes: &[u8]) -> Option<(u32, u32)> {
    let sep = bytes.iter().position(|&b| b == b';')?;
    let a_bytes = &bytes[..sep];
    let b_bytes = &bytes[sep + 1..];
    if !is_ascii_digits(a_bytes) || !is_ascii_digits(b_bytes) {
        return None;
    }
    let a = std::str::from_utf8(a_bytes).ok()?.parse::<u32>().ok()?;
    let b = std::str::from_utf8(b_bytes).ok()?.parse::<u32>().ok()?;
    Some((a, b))
}

fn parse_two_positive_ints(bytes: &[u8]) -> Option<(u32, u32)> {
    let (a, b) = parse_two_non_negative_ints(bytes)?;
    if a == 0 || b == 0 {
        return None;
    }
    Some((a, b))
}

fn is_valid_csi_query_reply(params: &[u8], final_byte: u8) -> bool {
    match final_byte {
        // DA1 (`\x1b[?...c`), DA2 (`\x1b[>Pp;Pv;Pcc`), DA3 (`\x1b[=...;...c`).
        // Rejects queries and empty segments such as `\x1b[c`, `\x1b[>0c`, `\x1b[>0;c`, `\x1b[=0c`.
        b'c' => match params.first() {
            Some(b'?') => is_non_empty_digit_segments(&params[1..]),
            Some(b'>' | b'=') => {
                let rest = &params[1..];
                rest.contains(&b';') && is_non_empty_digit_segments(rest)
            }
            _ => false,
        },
        // CPR (`\x1b[row;colR`) and DECXCPR (`\x1b[?row;colR`).
        // Matches `terminal-query-reply.ts`: accept all valid positive row/col pairs (including
        // row 1 cols 2..=16) so real CPR replies are never stranded behind ETX ahead of DA1.
        b'R' => {
            let body = params.strip_prefix(b"?").unwrap_or(params);
            parse_two_positive_ints(body).is_some()
        }
        // DECRQM (`\x1b[?mode;status$y` or `\x1b[mode;status$y`).
        b'y' => {
            let Some(body) = params.strip_suffix(b"$") else {
                return false;
            };
            let body = body.strip_prefix(b"?").unwrap_or(body);
            let Some(sep) = body.iter().position(|&b| b == b';') else {
                return false;
            };
            let mode = &body[..sep];
            let status = &body[sep + 1..];
            is_ascii_digits(mode) && matches!(status, b"0" | b"1" | b"2" | b"3" | b"4")
        }
        // DSR replies: ANSI `\x1b[0n` / `\x1b[3n`, color-scheme `\x1b[?997;1n` / `\x1b[?997;2n`,
        // and standard DEC private DSR status reports (explicitly rejecting queries like `\x1b[?6n`).
        b'n' => {
            if let Some(rest) = params.strip_prefix(b"?") {
                matches!(
                    rest,
                    b"10" | b"11" | b"13" | b"20" | b"21" | b"50" | b"70" | b"73" | b"997;1" | b"997;2"
                )
            } else {
                matches!(params, b"0" | b"3")
            }
        }
        // XTWINOPS window reports: `\x1b[1t`, `\x1b[2t`, `\x1b[3;x;yt` (0-based coordinates),
        // `\x1b[4;h;wt`, `\x1b[6;h;wt`, `\x1b[8;r;ct`.
        b't' => {
            if matches!(params, b"1" | b"2") {
                return true;
            }
            let Some(sep) = params.iter().position(|&b| b == b';') else {
                return false;
            };
            let code = &params[..sep];
            let rest = &params[sep + 1..];
            match code {
                b"3" => parse_two_non_negative_ints(rest).is_some(),
                b"4" | b"6" | b"8" => parse_two_positive_ints(rest).is_some(),
                _ => false,
            }
        }
        // FocusIn (`\x1b[I`) and FocusOut (`\x1b[O`) carry no parameters.
        b'I' | b'O' => params.is_empty(),
        // Kitty keyboard flags reply (`\x1b[?<flags>u`). Plain CSI-u keystrokes lack `?`.
        b'u' => {
            let Some(rest) = params.strip_prefix(b"?") else {
                return false;
            };
            is_ascii_digits(rest)
        }
        _ => false,
    }
}

fn is_hex_component(s: &[u8]) -> bool {
    (1..=4).contains(&s.len()) && s.iter().all(u8::is_ascii_hexdigit)
}

fn is_valid_color_spec(s: &[u8]) -> bool {
    if let Some(rest) = s.strip_prefix(b"rgb:") {
        let mut parts = rest.split(|&b| b == b'/');
        matches!(
            (parts.next(), parts.next(), parts.next(), parts.next()),
            (Some(r), Some(g), Some(b), None)
                if is_hex_component(r) && is_hex_component(g) && is_hex_component(b)
        )
    } else if let Some(rest) = s.strip_prefix(b"rgba:") {
        let mut parts = rest.split(|&b| b == b'/');
        matches!(
            (parts.next(), parts.next(), parts.next(), parts.next(), parts.next()),
            (Some(r), Some(g), Some(b), Some(a), None)
                if is_hex_component(r)
                    && is_hex_component(g)
                    && is_hex_component(b)
                    && is_hex_component(a)
        )
    } else if let Some(rest) = s.strip_prefix(b"#") {
        matches!(rest.len(), 3 | 6 | 8 | 9 | 12) && rest.iter().all(u8::is_ascii_hexdigit)
    } else {
        false
    }
}

fn is_valid_osc_query_reply(body: &[u8]) -> bool {
    if body.is_empty() || !body.iter().all(|&b| (0x20..=0x7E).contains(&b)) {
        return false;
    }
    let Some(sep) = body.iter().position(|&b| b == b';') else {
        return false;
    };
    let code_bytes = &body[..sep];
    if !is_ascii_digits(code_bytes) {
        return false;
    }
    let Ok(code) = std::str::from_utf8(code_bytes)
        .ok()
        .and_then(|s| s.parse::<u32>().ok())
        .ok_or(())
    else {
        return false;
    };
    let rest = &body[sep + 1..];
    match code {
        // OSC 4 palette reply: `4;<index>;rgb:...`
        4 => {
            let Some(sep2) = rest.iter().position(|&b| b == b';') else {
                return false;
            };
            is_ascii_digits(&rest[..sep2]) && is_valid_color_spec(&rest[sep2 + 1..])
        }
        // OSC 10..=19 dynamic color replies: `10;rgb:...`, `11;rgb:...`, etc.
        10..=19 => is_valid_color_spec(rest),
        // Orca Program Status Protocol reply (`protocol.ts`): `7501;?:states=...:kinds=...`
        // Each `:` segment must be `<key>=<comma-separated tokens>`; rejects `7501;?` and `7501;?:junk`.
        7501 => {
            let Some(attrs) = rest.strip_prefix(b"?:") else {
                return false;
            };
            !attrs.is_empty()
                && attrs.split(|&b| b == b':').all(|pair| {
                    let Some(eq) = pair.iter().position(|&b| b == b'=') else {
                        return false;
                    };
                    let key = &pair[..eq];
                    let vals = &pair[eq + 1..];
                    !key.is_empty()
                        && key.iter().all(u8::is_ascii_lowercase)
                        && !vals.is_empty()
                        && vals.split(|&b| b == b',').all(|tok| {
                            !tok.is_empty()
                                && tok
                                    .iter()
                                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_')
                        })
                })
        }
        _ => false,
    }
}

fn is_valid_hex_string(bytes: &[u8]) -> bool {
    !bytes.is_empty() && bytes.len().is_multiple_of(2) && bytes.iter().all(u8::is_ascii_hexdigit)
}

fn is_valid_dcs_query_reply(body: &[u8]) -> bool {
    if body.is_empty() || !body.iter().all(|&b| (0x20..=0x7E).contains(&b)) {
        return false;
    }
    // XTVERSION (`>|text`)
    if let Some(rest) = body.strip_prefix(b">|") {
        return !rest.is_empty();
    }
    // DA3 (`!|XXXXXXXX`)
    if let Some(rest) = body.strip_prefix(b"!|") {
        return rest.len() == 8 && rest.iter().all(u8::is_ascii_hexdigit);
    }
    // DECRQSS (`0$r` invalid with empty body / `1$r<setting>`)
    if body == b"0$r" {
        return true;
    }
    if let Some(rest) = body.strip_prefix(b"1$r") {
        return !rest.is_empty();
    }
    // XTGETTCAP (`0+r<hex>` / `1+r<hex>[=<hex>](;<hex>[=<hex>])*`)
    if let Some(rest) = body.strip_prefix(b"0+r").or_else(|| body.strip_prefix(b"1+r")) {
        if rest.is_empty() {
            return false;
        }
        return rest.split(|&b| b == b';').all(|entry| {
            if let Some(eq) = entry.iter().position(|&b| b == b'=') {
                let key = &entry[..eq];
                let val = &entry[eq + 1..];
                is_valid_hex_string(key) && (val.is_empty() || is_valid_hex_string(val))
            } else {
                is_valid_hex_string(entry)
            }
        });
    }
    false
}

fn is_valid_apc_query_reply(body: &[u8]) -> bool {
    // Kitty graphics acknowledgement matching `terminal-query-reply.ts`:
    // `\x1b_Gi=<digits>(,p=<digits>)?;(OK|E[A-Z]+:<printable>)\x1b\\`
    let Some(rest) = body.strip_prefix(b"Gi=") else {
        return false;
    };
    let Some(sep) = rest.iter().position(|&b| b == b';') else {
        return false;
    };
    let header = &rest[..sep];
    let msg = &rest[sep + 1..];
    let header_ok = if let Some(comma) = header.iter().position(|&b| b == b',') {
        let id = &header[..comma];
        let p_part = &header[comma + 1..];
        is_ascii_digits(id) && p_part.strip_prefix(b"p=").is_some_and(is_ascii_digits)
    } else {
        is_ascii_digits(header)
    };
    if !header_ok || !msg.iter().all(|&b| (0x20..=0x7E).contains(&b)) {
        return false;
    }
    if msg == b"OK" {
        return true;
    }
    if let Some(colon) = msg.iter().position(|&b| b == b':') {
        let code = &msg[..colon];
        return code.len() >= 2
            && code[0] == b'E'
            && code[1..].iter().all(u8::is_ascii_uppercase);
    }
    false
}

fn find_st_or_bel(bytes: &[u8], start: usize, allow_bel: bool) -> Option<(usize, usize)> {
    let mut i = start;
    while i < bytes.len() {
        if allow_bel && bytes[i] == 0x07 {
            return Some((i, i + 1));
        }
        if bytes[i] == 0x1B {
            if i + 1 < bytes.len() && bytes[i + 1] == b'\\' {
                return Some((i, i + 2));
            }
            return None;
        }
        i += 1;
    }
    None
}

/// Returns `true` when `bytes` is a bounded payload consisting solely of one or more complete
/// terminal query responses with no `0x03` byte.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn is_terminal_query_reply(bytes: &[u8]) -> bool {
    if bytes.is_empty() || bytes.len() > MAX_STARTUP_QUERY_REPLY_BYTES || bytes.contains(&0x03) {
        return false;
    }
    let mut i = 0;
    let mut saw_seq = false;
    while i < bytes.len() {
        if bytes[i] != 0x1B || i + 1 >= bytes.len() {
            return false;
        }
        match bytes[i + 1] {
            b'[' => {
                let param_start = i + 2;
                i = param_start;
                while i < bytes.len() && (0x20..=0x3F).contains(&bytes[i]) {
                    i += 1;
                }
                if i >= bytes.len() {
                    return false;
                }
                let final_byte = bytes[i];
                if !is_valid_csi_query_reply(&bytes[param_start..i], final_byte) {
                    return false;
                }
                i += 1;
                saw_seq = true;
            }
            b']' => {
                let body_start = i + 2;
                let Some((body_end, next)) = find_st_or_bel(bytes, body_start, true) else {
                    return false;
                };
                if !is_valid_osc_query_reply(&bytes[body_start..body_end]) {
                    return false;
                }
                i = next;
                saw_seq = true;
            }
            b'P' => {
                let body_start = i + 2;
                let Some((body_end, next)) = find_st_or_bel(bytes, body_start, false) else {
                    return false;
                };
                if !is_valid_dcs_query_reply(&bytes[body_start..body_end]) {
                    return false;
                }
                i = next;
                saw_seq = true;
            }
            b'_' => {
                let body_start = i + 2;
                let Some((body_end, next)) = find_st_or_bel(bytes, body_start, false) else {
                    return false;
                };
                if !is_valid_apc_query_reply(&bytes[body_start..body_end]) {
                    return false;
                }
                i = next;
                saw_seq = true;
            }
            _ => return false,
        }
    }
    saw_seq
}

/// Outcome of polling the Windows startup write queue for the next chunk to write.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, PartialEq, Eq)]
pub enum NextWriteAction {
    /// Write this slice immediately (guaranteed <= `WINDOWS_WRITE_SLICE_BYTES`).
    Write(Vec<u8>),
    /// Write the opener separately without polling for interrupts in between.
    WritePasteStart(Vec<u8>),
    /// Only startup-deferred chunks remain; wait up to this duration for readiness or new work.
    Wait(Duration),
    /// All queues are empty; the drainer can mark `draining = false` and exit.
    Idle,
}

#[cfg_attr(not(windows), allow(dead_code))]
struct SequencedChunk {
    seq: u64,
    bytes: Vec<u8>,
    split_paste: bool,
}

pub const PASTE_OPEN: &[u8] = b"\x1b[200~";

// ConPTY can type the closing marker literally if a 4 KiB read ends in ESC or ESC [.
fn split_conpty_paste(data: &[u8]) -> bool {
    data.len() <= 16 * 1024
        && matches!(data.len() % 4096, 4 | 5)
        && data
            .strip_prefix(PASTE_OPEN)
            .and_then(|body| body.strip_suffix(b"\x1b[201~"))
            .is_some_and(|body| !body.contains(&0x1b))
}

impl SequencedChunk {
    fn into_action(self) -> NextWriteAction {
        if self.split_paste {
            NextWriteAction::WritePasteStart(self.bytes)
        } else {
            NextWriteAction::Write(self.bytes)
        }
    }
}

/// Windows ConPTY startup write queue with separate per-tier FIFOs, monotonic arrival sequence
/// numbers, and independent per-tier reserves that can borrow unused ordinary capacity:
/// 1. `query_replies`: startup handshake replies (DA1/CPR/OSC 7501/etc.) — classified & reserved
///    from arrival, merged by `seq` with `immediate` when no interrupt is pending (so replies
///    never splice pastes), and drained strictly first whenever an interrupt is deferred or ready.
/// 2. `priority_ready`: ready priority control interrupts (`signal("INT")`) — preempt bulk writes.
/// 3. `immediate`: ready ordinary writes (and promoted `deferred` tail via one-time linear `append`).
/// 4. `deferred` / `deferred_priority_interrupt`: held during startup grace until visible output
///    + 100ms settle or the 5s silent ceiling.
#[cfg_attr(not(windows), allow(dead_code))]
pub struct WindowsStartupWriteQueue {
    query_replies: VecDeque<SequencedChunk>,
    priority_ready: VecDeque<Vec<u8>>,
    immediate: VecDeque<SequencedChunk>,
    deferred: VecDeque<SequencedChunk>,
    deferred_priority_interrupt: VecDeque<Vec<u8>>,
    next_seq: u64,
    ordinary_bytes: usize,
    query_reply_bytes: usize,
    control_bytes: usize,
    pub queued_bytes: usize,
    pub draining: bool,
    pub overflow_warned: bool,
    startup_ready: bool,
    startup_visible_seen: bool,
    startup_interrupt_seen: bool,
    startup_deadline: Instant,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl WindowsStartupWriteQueue {
    pub fn new(now: Instant) -> Self {
        Self {
            query_replies: VecDeque::new(),
            priority_ready: VecDeque::new(),
            immediate: VecDeque::new(),
            deferred: VecDeque::new(),
            deferred_priority_interrupt: VecDeque::new(),
            next_seq: 0,
            ordinary_bytes: 0,
            query_reply_bytes: 0,
            control_bytes: 0,
            queued_bytes: 0,
            draining: false,
            overflow_warned: false,
            startup_ready: false,
            startup_visible_seen: false,
            startup_interrupt_seen: false,
            startup_deadline: now + WINDOWS_STARTUP_CTRL_C_GRACE,
        }
    }

    fn alloc_seq(&mut self) -> u64 {
        let seq = self.next_seq;
        self.next_seq = self.next_seq.wrapping_add(1);
        seq
    }

    fn promote_deferred(&mut self) {
        self.startup_ready = true;
        // One-time linear O(k) transfer (amortized O(1) per chunk): pending `query_replies`
        // remain strictly ahead of promoted `priority_ready` interrupts, which remain ahead of
        // remaining bulk `immediate` writes and the promoted `deferred` ordinary tail.
        self.priority_ready
            .append(&mut self.deferred_priority_interrupt);
        self.immediate.append(&mut self.deferred);
    }

    /// Computes a UTF-8-safe split index <= `WINDOWS_WRITE_SLICE_BYTES`, stepping back up to 3
    /// bytes when a boundary lands on a UTF-8 continuation byte so preemption never splits a
    /// multi-byte UTF-8 code point.
    fn utf8_safe_split_len(data: &[u8], limit: usize) -> usize {
        let mut split = data.len().min(limit);
        if split < data.len() {
            let mut back = 0;
            while back < 3 && split > back && (data[split - back] & 0xC0) == 0x80 {
                back += 1;
            }
            if back > 0 && back < split && (data[split - back] & 0xC0) != 0x80 {
                split -= back;
            }
        }
        split
    }

    fn push_back_sliced(target: &mut VecDeque<Vec<u8>>, mut data: &[u8]) {
        while !data.is_empty() {
            let split = Self::utf8_safe_split_len(data, WINDOWS_WRITE_SLICE_BYTES);
            target.push_back(data[..split].to_vec());
            data = &data[split..];
        }
    }

    fn push_back_sequenced(target: &mut VecDeque<SequencedChunk>, seq: u64, mut data: &[u8]) {
        let mut split_paste = split_conpty_paste(data);
        while !data.is_empty() {
            // Keep a priority interrupt out of the closing marker when it crosses 8 KiB.
            let limit = if split_paste {
                WINDOWS_WRITE_SLICE_BYTES - PASTE_OPEN.len()
            } else {
                WINDOWS_WRITE_SLICE_BYTES
            };
            let split = Self::utf8_safe_split_len(data, limit);
            target.push_back(SequencedChunk {
                seq,
                bytes: data[..split].to_vec(),
                split_paste,
            });
            split_paste = false;
            data = &data[split..];
        }
    }

    /// Records the child's first visible output byte. If the 5s silent fallback deadline already
    /// elapsed without a prior poll, promotes immediately instead of re-arming a late 100ms hold;
    /// otherwise grants the full 100ms post-visible settle window.
    pub fn on_visible_output(&mut self, now: Instant) -> bool {
        if self.startup_ready || self.startup_visible_seen {
            return false;
        }
        if now >= self.startup_deadline {
            self.promote_deferred();
            return true;
        }
        self.startup_visible_seen = true;
        self.startup_deadline = now + WINDOWS_STARTUP_POST_VISIBLE_SETTLE;
        true
    }

    /// Enqueues `data` with UTF-8-safe 8 KiB chunk slicing and independent per-tier reserves that
    /// can borrow unused ordinary capacity (e.g. 256 OSC 4 palette replies + DA1) while still
    /// guaranteeing 4 KiB query headroom and 4 KiB control headroom even at 16 MiB saturation.
    /// Startup query replies are always classified & reserved from arrival so pre-interrupt
    /// replies preserve exact reply ordering and never get torn or rejected if Ctrl+C arrives later.
    /// Returns `Ok(need_spawn)` or `Err(())` when capacity would be exceeded.
    pub fn enqueue(
        &mut self,
        data: &[u8],
        now: Instant,
        max_ordinary_bytes: usize,
        query_reserve_bytes: usize,
        control_reserve_bytes: usize,
        priority_front: bool,
    ) -> Result<bool, ()> {
        if !self.startup_ready && now >= self.startup_deadline {
            self.promote_deferred();
        }
        let has_deferred_interrupt =
            !self.deferred.is_empty() || !self.deferred_priority_interrupt.is_empty();
        // Classify & reserve startup query replies from arrival (not only after an interrupt)
        // so CPR/OSC 7501 -> SIGINT -> DA1 preserves reply FIFO and never tears multi-slice replies.
        let is_query_reply = !self.startup_ready && !priority_front && is_terminal_query_reply(data);

        let query_borrowed = self.query_reply_bytes.saturating_sub(query_reserve_bytes);
        let control_borrowed = self.control_bytes.saturating_sub(control_reserve_bytes);

        if is_query_reply {
            let available_ordinary =
                max_ordinary_bytes.saturating_sub(self.ordinary_bytes.saturating_add(control_borrowed));
            let query_limit = query_reserve_bytes.saturating_add(available_ordinary);
            if self.query_reply_bytes.saturating_add(data.len()) > query_limit {
                return Err(());
            }
            let seq = self.alloc_seq();
            self.query_reply_bytes += data.len();
            self.queued_bytes += data.len();
            Self::push_back_sequenced(&mut self.query_replies, seq, data);
        } else if priority_front {
            let available_ordinary =
                max_ordinary_bytes.saturating_sub(self.ordinary_bytes.saturating_add(query_borrowed));
            let control_limit = control_reserve_bytes.saturating_add(available_ordinary);
            if self.control_bytes.saturating_add(data.len()) > control_limit {
                return Err(());
            }
            self.control_bytes += data.len();
            self.queued_bytes += data.len();
            if self.startup_ready || !data.contains(&0x03) {
                Self::push_back_sliced(&mut self.priority_ready, data);
            } else {
                self.startup_interrupt_seen = true;
                Self::push_back_sliced(&mut self.deferred_priority_interrupt, data);
            }
        } else {
            let ordinary_used = self
                .ordinary_bytes
                .saturating_add(query_borrowed)
                .saturating_add(control_borrowed);
            if ordinary_used.saturating_add(data.len()) > max_ordinary_bytes {
                return Err(());
            }
            let seq = self.alloc_seq();
            self.ordinary_bytes += data.len();
            self.queued_bytes += data.len();
            if self.startup_ready {
                Self::push_back_sequenced(&mut self.immediate, seq, data);
            } else if has_deferred_interrupt {
                // Hold subsequent ordinary writes behind any deferred Ctrl+C (inline or signal("INT"))
                // so a later command cannot execute before an already-issued interrupt.
                Self::push_back_sequenced(&mut self.deferred, seq, data);
            } else if let Some(ctrl_c_idx) = data.iter().position(|&b| b == 0x03) {
                self.startup_interrupt_seen = true;
                Self::push_back_sequenced(&mut self.immediate, seq, &data[..ctrl_c_idx]);
                Self::push_back_sequenced(&mut self.deferred, seq, &data[ctrl_c_idx..]);
            } else {
                Self::push_back_sequenced(&mut self.immediate, seq, data);
            }
        }

        if self.draining {
            Ok(false)
        } else {
            self.draining = true;
            Ok(true)
        }
    }

    pub fn next_action(&mut self, now: Instant, max_ordinary_bytes: usize) -> NextWriteAction {
        if !self.startup_ready && now >= self.startup_deadline {
            self.promote_deferred();
        }
        let bypass_replies_first =
            self.startup_interrupt_seen || !self.priority_ready.is_empty();

        if !bypass_replies_first {
            // Merge `query_replies` and `immediate` by arrival sequence when no interrupt is
            // pending so replies never splice an earlier in-flight paste.
            let take_query = match (self.query_replies.front(), self.immediate.front()) {
                (Some(q), Some(i)) => q.seq <= i.seq,
                (Some(_), None) => true,
                _ => false,
            };
            if take_query {
                let chunk = self.query_replies.pop_front().expect("checked Some");
                self.query_reply_bytes = self.query_reply_bytes.saturating_sub(chunk.bytes.len());
                self.queued_bytes = self.queued_bytes.saturating_sub(chunk.bytes.len());
                return chunk.into_action();
            }
            if let Some(chunk) = self.immediate.pop_front() {
                self.ordinary_bytes = self.ordinary_bytes.saturating_sub(chunk.bytes.len());
                self.queued_bytes = self.queued_bytes.saturating_sub(chunk.bytes.len());
                if self.ordinary_bytes <= max_ordinary_bytes / 2 {
                    self.overflow_warned = false;
                }
                return chunk.into_action();
            }
        } else {
            // When an interrupt is deferred or ready, drain ALL pending startup query replies
            // first (preserving CPR -> DA1 order and keeping multi-slice replies untorn), then
            // ready priority interrupts, then remaining ordinary writes.
            if let Some(chunk) = self.query_replies.pop_front() {
                self.query_reply_bytes = self.query_reply_bytes.saturating_sub(chunk.bytes.len());
                self.queued_bytes = self.queued_bytes.saturating_sub(chunk.bytes.len());
                return chunk.into_action();
            }
            if let Some(bytes) = self.priority_ready.pop_front() {
                self.control_bytes = self.control_bytes.saturating_sub(bytes.len());
                self.queued_bytes = self.queued_bytes.saturating_sub(bytes.len());
                return NextWriteAction::Write(bytes);
            }
            if let Some(chunk) = self.immediate.pop_front() {
                self.ordinary_bytes = self.ordinary_bytes.saturating_sub(chunk.bytes.len());
                self.queued_bytes = self.queued_bytes.saturating_sub(chunk.bytes.len());
                if self.ordinary_bytes <= max_ordinary_bytes / 2 {
                    self.overflow_warned = false;
                }
                return chunk.into_action();
            }
        }

        if !self.startup_ready
            && (!self.deferred.is_empty() || !self.deferred_priority_interrupt.is_empty())
        {
            let wait = self.startup_deadline.saturating_duration_since(now);
            return NextWriteAction::Wait(wait);
        }
        self.draining = false;
        self.overflow_warned = false;
        NextWriteAction::Idle
    }

    pub fn clear(&mut self) {
        self.query_replies.clear();
        self.priority_ready.clear();
        self.immediate.clear();
        self.deferred.clear();
        self.deferred_priority_interrupt.clear();
        self.ordinary_bytes = 0;
        self.query_reply_bytes = 0;
        self.control_bytes = 0;
        self.queued_bytes = 0;
        self.draining = false;
        self.overflow_warned = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_conpty_startup_framing_and_detects_first_visible_prompt_byte() {
        let mut scanner = StartupVisibleOutputScanner::default();
        assert!(!scanner.feed(b"\x1b[1t\x1b[c\x1b[?1004h\x1b[?9001h"));
        assert!(!scanner.feed(
            b"\x1b[?25l\x1b[2J\x1b[m\x1b[H\x1b]0;C:\\WINDOWS\\System32\\powershell.exe\x07\x1b[?25h"
        ));
        assert!(!scanner.feed(b"   \r\n\t"));
        assert!(scanner.feed(b"\x1b[?25l\x1b[HPS C:\\> "));
    }

    #[test]
    fn handles_escape_sequences_split_across_chunks() {
        let mut scanner = StartupVisibleOutputScanner::default();
        assert!(!scanner.feed(b"\x1b]0;C:\\Windows\\System32"));
        assert!(!scanner.feed(b"\\cmd.exe\x1b"));
        assert!(!scanner.feed(b"\\\x1b[2"));
        assert!(!scanner.feed(b"J "));
        assert!(scanner.feed(b"C"));
    }

    #[test]
    fn ignores_utf8_titles_containing_0x9c_continuation_bytes_across_every_split() {
        // `Ü` (C3 9C) and `М` (D0 9C) contain byte 0x9C; must NEVER terminate OSC/DCS/APC early.
        let osc_title = "\x1b]0;C:\\Users\\Üser\\Москва\\powershell.exe\x07".as_bytes();
        let dcs_utf8 = "\x1bPÜser Москва\x1b\\".as_bytes();
        for payload in [osc_title, dcs_utf8] {
            for split in 0..=payload.len() {
                let mut scanner = StartupVisibleOutputScanner::default();
                assert!(
                    !scanner.feed(&payload[..split]),
                    "false readiness before split {split}"
                );
                assert!(
                    !scanner.feed(&payload[split..]),
                    "false readiness after split {split}"
                );
                assert!(scanner.feed(b"P"));
            }
        }
    }

    #[test]
    fn ignores_utf8_bom_c1_controls_c1_restarts_and_esc_nul_del() {
        let mut scanner = StartupVisibleOutputScanner::default();
        // UTF-8 BOM split across chunks must not trigger readiness.
        assert!(!scanner.feed(b"\xEF\xBB"));
        assert!(!scanner.feed(b"\xBF"));
        // UTF-8 C1 CSI (\xC2\x9B 2 J) and NBSP (\xC2\xA0).
        assert!(!scanner.feed(b"\xC2\x9B2J\xC2\xA0"));
        // ESC followed by NUL or DEL stays in ESC state so following `[2J` is still CSI.
        assert!(!scanner.feed(b"\x1b\x00[2J\x1b\x7f[H"));
        // C1 CSI restart inside an unterminated CSI and C1 OSC restart inside DCS.
        assert!(!scanner.feed(b"\x1b[?25\xC2\x9B2J"));
        assert!(!scanner.feed(b"\x1bPdcs\xC2\x9D0;title\xC2\x9C"));
        // C1 IND/NEL inside CSI or OSC exits to Normal so following visible prompt is not swallowed.
        let mut s_ind = StartupVisibleOutputScanner::default();
        assert!(!s_ind.feed(b"\x1b[?25\xC2\x84"));
        assert!(s_ind.feed(b"P"));
        let mut s_nel = StartupVisibleOutputScanner::default();
        assert!(!s_nel.feed(b"\x1b]0;title\xC2\x85"));
        assert!(s_nel.feed(b"P"));
        // ESC followed by UTF-8 BOM + OSC title must restore ESC so `]0;title\x07` is still OSC.
        let mut s_esc_bom = StartupVisibleOutputScanner::default();
        assert!(!s_esc_bom.feed(b"\x1b\xEF\xBB\xBF]0;title\x07\x1b\xC2\xA0"));
        assert!(s_esc_bom.feed(b"P"));
    }

    #[test]
    fn detects_utf8_visible_output_including_non_bom_ef_and_non_c1_c2() {
        let mut scanner = StartupVisibleOutputScanner::default();
        assert!(!scanner.feed(b"\x1b[?25h"));
        assert!(scanner.feed("❯ ".as_bytes()));

        let mut s2 = StartupVisibleOutputScanner::default();
        assert!(s2.feed("¡".as_bytes()));

        let mut s3 = StartupVisibleOutputScanner::default();
        assert!(s3.feed("\u{F000}".as_bytes()));
    }

    #[test]
    fn classifies_terminal_query_replies_strictly() {
        // Valid query replies (aligned with terminal-query-reply.ts & query-responder.ts).
        assert!(is_terminal_query_reply(b"\x1b[?1;0c"));
        assert!(is_terminal_query_reply(b"\x1b[>0;10;1c"));
        assert!(is_terminal_query_reply(b"\x1b[1;1R"));
        assert!(is_terminal_query_reply(b"\x1b[1;2R")); // Row-1 col-2 CPR must not strand behind ETX
        assert!(is_terminal_query_reply(b"\x1b[5;2R"));
        assert!(is_terminal_query_reply(b"\x1b[?1;2R"));
        assert!(is_terminal_query_reply(b"\x1b[?1;0c\x1b[1;1R"));
        assert!(is_terminal_query_reply(b"\x1b[?2004;2$y"));
        assert!(is_terminal_query_reply(b"\x1b[0n"));
        assert!(is_terminal_query_reply(b"\x1b[?997;1n"));
        assert!(is_terminal_query_reply(b"\x1b[3;0;0t"));
        assert!(is_terminal_query_reply(b"\x1b[8;24;80t"));
        assert!(is_terminal_query_reply(b"\x1b[I"));
        assert!(is_terminal_query_reply(b"\x1b[O"));
        assert!(is_terminal_query_reply(b"\x1b[?1u"));
        assert!(is_terminal_query_reply(b"\x1b_Gi=31;OK\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1b_Gi=31,p=2;ENOENT:missing\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1bP>|xterm.js(5.5)\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1bP!|00000000\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1bP0$r\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1bP1$r0m\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1bP1+r544E=787465726D\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1b]11;rgb:0000/0000/0000\x07"));
        assert!(is_terminal_query_reply(b"\x1b]10;rgb:ffff/ffff/ffff\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1b]4;1;rgb:ff/00/00\x07"));
        assert!(is_terminal_query_reply(
            b"\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\"
        ));

        // Must reject user input, queries, plain CSI-u keys, Kitty uploads, malformed OSC/DCS, and ETX.
        assert!(!is_terminal_query_reply(b""));
        assert!(!is_terminal_query_reply(b"\x03"));
        assert!(!is_terminal_query_reply(b"\x1b[?1;0c\x03"));
        assert!(!is_terminal_query_reply(b"\x1b[A"));
        assert!(!is_terminal_query_reply(b"\x1b[>0c")); // DA2 query, not reply
        assert!(!is_terminal_query_reply(b"\x1b[>0;c")); // Malformed trailing semicolon
        assert!(!is_terminal_query_reply(b"\x1b[?;1c")); // Malformed leading semicolon
        assert!(!is_terminal_query_reply(b"\x1b[=0c")); // DA3 query, not reply
        assert!(!is_terminal_query_reply(b"\x1b[+2;3R")); // Malformed signed int
        assert!(!is_terminal_query_reply(b"\x1b]+10;rgb:ffff/ffff/ffff\x07")); // Signed OSC code
        assert!(!is_terminal_query_reply(b"\x1b[?6n")); // DECXCPR query, not reply
        assert!(!is_terminal_query_reply(b"\x1b[?996n")); // Color-scheme query, not reply
        assert!(!is_terminal_query_reply(b"\x1b[97u")); // Kitty key 'a'
        assert!(!is_terminal_query_reply(b"\x1b[1;5I")); // Non-focus CSI I
        assert!(!is_terminal_query_reply(b"\x1b[c")); // DA1 query, not reply
        assert!(!is_terminal_query_reply(b"echo hi\r"));
        assert!(!is_terminal_query_reply(b"\x1b[?1;0cfoo"));
        assert!(!is_terminal_query_reply(b"\x1b]10;unterminated"));
        assert!(!is_terminal_query_reply(b"\x1b]10;not-a-color\x07"));
        assert!(!is_terminal_query_reply(b"\x1b]10;rgb:not_hex\x07"));
        assert!(!is_terminal_query_reply(b"\x1b]0;window title\x07"));
        assert!(!is_terminal_query_reply(b"\x1b]7501;?\x1b\\")); // OSC 7501 query, not reply
        assert!(!is_terminal_query_reply(b"\x1b]7501;?:junk\x1b\\")); // Malformed OSC 7501
        assert!(!is_terminal_query_reply(b"\x1b]52;c;aGVsbG8=\x1b\\")); // OSC 52 not startup query
        assert!(!is_terminal_query_reply(b"\x1b_Ga=T,f=100;AAAA\x1b\\")); // Kitty upload, not ack
        assert!(!is_terminal_query_reply(b"\x1b_Gno-semicolon\x1b\\"));
        assert!(!is_terminal_query_reply(b"\x1bP0$rjunk\x1b\\")); // Malformed invalid DECRQSS
        assert!(!is_terminal_query_reply(b"\x1bP1+rNOTHEX\x1b\\"));
        assert!(!is_terminal_query_reply(b"\x1bP!|short\x1b\\"));
    }

    #[test]
    fn startup_queue_preempts_bulk_writes_holds_commands_behind_sigint_and_keeps_independent_headrooms()
    {
        let t0 = Instant::now();
        let cap = 16 * 1024 * 1024;
        let query_cap = 4 * 1024;
        let control_cap = 4 * 1024;
        let mut q = WindowsStartupWriteQueue::new(t0);

        // Queue 64 KiB of normal input (8 slices of 8 KiB) before startup is ready.
        let bulk = vec![b'a'; 64 * 1024];
        assert_eq!(q.enqueue(&bulk, t0, cap, query_cap, control_cap, false), Ok(true));
        // Send priority SIGINT (`signal("INT")`) during startup.
        assert_eq!(q.enqueue(b"\x03", t0, cap, query_cap, control_cap, true), Ok(false));
        // A later ordinary command arriving after signal("INT") must NOT overtake signal("INT").
        assert_eq!(q.enqueue(b"later\r", t0, cap, query_cap, control_cap, false), Ok(false));

        // First slice drains immediately while startup is still pending.
        let first = q.next_action(t0, cap);
        assert!(matches!(first, NextWriteAction::Write(ref b) if b.len() == WINDOWS_WRITE_SLICE_BYTES));

        // Even a late visible banner at 4999ms gets the full 100ms settle window (until 5099ms).
        let t_late = t0 + Duration::from_millis(4999);
        assert!(q.on_visible_output(t_late));
        let second = q.next_action(t0 + Duration::from_millis(5050), cap);
        assert!(
            matches!(second, NextWriteAction::Write(ref b) if b == &vec![b'a'; WINDOWS_WRITE_SLICE_BYTES])
        );

        // Once the full 100ms settle elapses (5099ms), priority SIGINT jumps ahead of remaining bulk
        // and runs strictly before `"later\r"`.
        let t_settled = t0 + Duration::from_millis(5100);
        assert_eq!(q.next_action(t_settled, cap), NextWriteAction::Write(vec![0x03]));
        let mut drained = Vec::new();
        while let NextWriteAction::Write(chunk) = q.next_action(t_settled, cap) {
            drained.extend_from_slice(&chunk);
        }
        assert!(drained.ends_with(b"later\r"));

        // Independent per-tier caps: 16 MiB held ordinary input + priority INT still admits a full
        // 4096-byte startup query reply, and full query headroom cannot starve priority SIGINT.
        let mut q2 = WindowsStartupWriteQueue::new(t0);
        let max_deferred = vec![b'x'; cap - 1];
        assert_eq!(q2.enqueue(b"\x03", t0, cap, query_cap, control_cap, false), Ok(true));
        assert_eq!(q2.enqueue(&max_deferred, t0, cap, query_cap, control_cap, false), Ok(false));
        assert_eq!(q2.enqueue(b"y", t0, cap, query_cap, control_cap, false), Err(()));
        assert_eq!(q2.enqueue(b"\x03", t0, cap, query_cap, control_cap, true), Ok(false));
        // Build an exact 4096-byte valid XTVERSION DCS query reply (`\x1bP>|` + 4089*'v' + `\x1b\\`).
        let mut full_reply = b"\x1bP>|".to_vec();
        full_reply.extend(std::iter::repeat_n(b'v', 4096 - 6));
        full_reply.extend_from_slice(b"\x1b\\");
        assert_eq!(full_reply.len(), 4096);
        assert!(is_terminal_query_reply(&full_reply));
        assert_eq!(q2.enqueue(&full_reply, t0, cap, query_cap, control_cap, false), Ok(false));
        // Query headroom is now full, yet another priority SIGINT still fits in control_cap.
        assert_eq!(q2.enqueue(b"\x1b[?1;0c", t0, cap, query_cap, control_cap, false), Err(()));
        assert_eq!(q2.enqueue(b"\x03", t0, cap, query_cap, control_cap, true), Ok(false));
    }

    #[test]
    fn conpty_paste_keeps_the_opener_with_its_first_slice_under_pressure() {
        let now = Instant::now();
        for size in [4100, 4101, 8196, 8197, 12292, 12293] {
            let mut queue = WindowsStartupWriteQueue::new(now);
            queue.promote_deferred();
            let paste = format!("\x1b[200~{}\x1b[201~", "x".repeat(size - 12));
            let data = paste.as_bytes();
            assert_eq!(queue.enqueue(data, now, 6, 0, 0, false), Err(()));
            assert_eq!(queue.next_action(now, 6), NextWriteAction::Idle);
            assert_eq!(queue.enqueue(data, now, size, 0, 0, false), Ok(true));
            let NextWriteAction::WritePasteStart(first) = queue.next_action(now, size) else {
                panic!("missing paste start");
            };
            let end = first.len();
            assert!(end > 6 && end <= 8192);
            assert_eq!(first, data[..end]);
            assert_eq!(queue.enqueue(b"\x03", now, size, 0, 1, true), Ok(false));
            assert_eq!(
                queue.next_action(now, size),
                NextWriteAction::Write(vec![3])
            );
            if end < size {
                assert!(data[end..].ends_with(b"x\x1b[201~"));
                assert_eq!(
                    queue.next_action(now, size),
                    NextWriteAction::Write(data[end..].to_vec())
                );
            }
        }
    }

    #[test]
    fn startup_queue_preserves_later_command_behind_signal_int_when_only_priority_int_queued() {
        let t0 = Instant::now();
        let cap = 16 * 1024 * 1024;
        let query_cap = 4 * 1024;
        let control_cap = 4 * 1024;
        let mut q = WindowsStartupWriteQueue::new(t0);

        assert_eq!(q.enqueue(b"\x03", t0, cap, query_cap, control_cap, true), Ok(true));
        assert_eq!(q.enqueue(b"echo after\r", t0, cap, query_cap, control_cap, false), Ok(false));
        // Neither may run before startup is ready.
        assert!(matches!(q.next_action(t0, cap), NextWriteAction::Wait(_)));

        let t_ready = t0 + WINDOWS_STARTUP_CTRL_C_GRACE;
        assert_eq!(q.next_action(t_ready, cap), NextWriteAction::Write(vec![0x03]));
        assert_eq!(
            q.next_action(t_ready, cap),
            NextWriteAction::Write(b"echo after\r".to_vec())
        );
        assert_eq!(q.next_action(t_ready, cap), NextWriteAction::Idle);
    }

    #[test]
    fn startup_queue_mixed_backlog_drains_query_replies_before_promoted_sigint_and_remaining_bulk()
    {
        let t0 = Instant::now();
        let cap = 16 * 1024 * 1024;
        let query_cap = 4 * 1024;
        let control_cap = 4 * 1024;

        // Test BOTH readiness deadlines (post-visible settle AND 5s silent ceiling) with a mixed
        // backlog: 16 KiB paste (slice 0 drained), then SIGINT, then CPR + OSC 7501 + DA1.
        for use_visible_settle in [false, true] {
            let mut q = WindowsStartupWriteQueue::new(t0);
            let paste = vec![b'p'; 16 * 1024];
            assert_eq!(q.enqueue(&paste, t0, cap, query_cap, control_cap, false), Ok(true));
            // Drain first 8 KiB slice so second 8 KiB slice remains in `immediate`.
            let s0 = q.next_action(t0, cap);
            assert!(matches!(s0, NextWriteAction::Write(ref b) if b.len() == WINDOWS_WRITE_SLICE_BYTES));

            // Now enqueue priority SIGINT and startup replies (CPR, OSC 7501, DA1).
            let t_mid = t0 + Duration::from_millis(50);
            assert_eq!(q.enqueue(b"\x03", t_mid, cap, query_cap, control_cap, true), Ok(false));
            assert_eq!(q.enqueue(b"\x1b[1;2R", t_mid, cap, query_cap, control_cap, false), Ok(false));
            assert_eq!(
                q.enqueue(
                    b"\x1b]7501;?:states=idle:kinds=permission\x1b\\",
                    t_mid,
                    cap,
                    query_cap,
                    control_cap,
                    false
                ),
                Ok(false)
            );
            assert_eq!(q.enqueue(b"\x1b[?1;0c", t_mid, cap, query_cap, control_cap, false), Ok(false));

            let t_ready = if use_visible_settle {
                assert!(q.on_visible_output(t_mid));
                t_mid + WINDOWS_STARTUP_POST_VISIBLE_SETTLE
            } else {
                t0 + WINDOWS_STARTUP_CTRL_C_GRACE
            };

            // Order MUST be: CPR -> OSC 7501 -> DA1 -> promoted SIGINT -> remaining 8 KiB bulk!
            assert_eq!(q.next_action(t_ready, cap), NextWriteAction::Write(b"\x1b[1;2R".to_vec()));
            assert_eq!(
                q.next_action(t_ready, cap),
                NextWriteAction::Write(b"\x1b]7501;?:states=idle:kinds=permission\x1b\\".to_vec())
            );
            assert_eq!(q.next_action(t_ready, cap), NextWriteAction::Write(b"\x1b[?1;0c".to_vec()));
            assert_eq!(q.next_action(t_ready, cap), NextWriteAction::Write(vec![0x03]));
            let s1 = q.next_action(t_ready, cap);
            assert!(matches!(s1, NextWriteAction::Write(ref b) if b.len() == WINDOWS_WRITE_SLICE_BYTES));
            assert_eq!(q.next_action(t_ready, cap), NextWriteAction::Idle);
        }

        // First visible output arriving at 60s (after 5s deadline, with no prior poll) must mark
        // startup ready immediately instead of re-arming a 100ms hold.
        let mut q2 = WindowsStartupWriteQueue::new(t0);
        let t_60s = t0 + Duration::from_secs(60);
        assert!(q2.on_visible_output(t_60s));
        assert_eq!(q2.enqueue(b"\x03", t_60s, cap, query_cap, control_cap, false), Ok(true));
        assert_eq!(q2.next_action(t_60s, cap), NextWriteAction::Write(vec![0x03]));
    }

    #[test]
    fn startup_queue_handles_many_small_writes_and_mixed_promotions_in_linear_time() {
        let t0 = Instant::now();
        let cap = 16 * 1024 * 1024;
        let query_cap = 256 * 1024;
        let control_cap = 256 * 1024;
        let mut q = WindowsStartupWriteQueue::new(t0);
        assert_eq!(q.enqueue(b"\x03", t0, cap, query_cap, control_cap, false), Ok(true));
        for _ in 0..32_000 {
            assert_eq!(q.enqueue(b"x", t0, cap, query_cap, control_cap, false), Ok(false));
        }
        // Also stress O(1) promotion with thousands of replies and interrupts (no quadratic scan).
        for _ in 0..8_000 {
            assert_eq!(q.enqueue(b"\x1b[I", t0, cap, query_cap, control_cap, false), Ok(false));
            assert_eq!(q.enqueue(b"\x03", t0, cap, query_cap, control_cap, true), Ok(false));
        }
        let t_ready = t0 + WINDOWS_STARTUP_CTRL_C_GRACE;
        let mut replies = 0usize;
        let mut ints = 0usize;
        let mut ordinary = 0usize;
        while let NextWriteAction::Write(chunk) = q.next_action(t_ready, cap) {
            if chunk == b"\x1b[I" {
                assert_eq!(ints, 0, "replies must drain before interrupts");
                replies += 1;
            } else if chunk == b"\x03" && ordinary == 0 && ints < 8_000 {
                ints += 1;
            } else {
                ordinary += chunk.len();
            }
        }
        assert_eq!(replies, 8_000);
        assert_eq!(ints, 8_000);
        assert_eq!(ordinary, 32_001);
        assert_eq!(q.queued_bytes, 0);
    }

    #[test]
    fn startup_queue_preserves_utf8_and_fifo_paste_without_ctrl_c_and_accepts_256_osc4_burst() {
        let t0 = Instant::now();
        let cap = 16 * 1024 * 1024;
        let query_reserve = 4 * 1024;
        let control_reserve = 4 * 1024;

        // 1. 8191 ASCII bytes + '中' (E4 B8 AD) followed by CPR with NO Ctrl+C:
        //    CPR must NOT splice between E4 and B8 AD, and slices must keep UTF-8 intact.
        let mut q = WindowsStartupWriteQueue::new(t0);
        let mut paste = vec![b'a'; 8191];
        paste.extend_from_slice("中".as_bytes());
        assert_eq!(q.enqueue(&paste, t0, cap, query_reserve, control_reserve, false), Ok(true));
        assert_eq!(q.enqueue(b"\x1b[1;1R", t0, cap, query_reserve, control_reserve, false), Ok(false));

        let s0 = q.next_action(t0, cap);
        let s1 = q.next_action(t0, cap);
        let s2 = q.next_action(t0, cap);
        assert_eq!(s0, NextWriteAction::Write(vec![b'a'; 8191]));
        assert_eq!(s1, NextWriteAction::Write("中".as_bytes().to_vec()));
        assert_eq!(s2, NextWriteAction::Write(b"\x1b[1;1R".to_vec()));
        assert_eq!(q.next_action(t0, cap), NextWriteAction::Idle);

        // Even when SIGINT preempts a UTF-8 paste, preemption lands on a UTF-8 character boundary.
        let mut q_preempt = WindowsStartupWriteQueue::new(t0);
        assert_eq!(
            q_preempt.enqueue(&paste, t0, cap, query_reserve, control_reserve, false),
            Ok(true)
        );
        assert_eq!(
            q_preempt.enqueue(b"\x03", t0, cap, query_reserve, control_reserve, true),
            Ok(false)
        );
        assert_eq!(q_preempt.next_action(t0, cap), NextWriteAction::Write(vec![b'a'; 8191]));
        let t_ready = t0 + WINDOWS_STARTUP_CTRL_C_GRACE;
        assert_eq!(q_preempt.next_action(t_ready, cap), NextWriteAction::Write(vec![0x03]));
        assert_eq!(
            q_preempt.next_action(t_ready, cap),
            NextWriteAction::Write("中".as_bytes().to_vec())
        );

        // 2. 256 OSC 4 palette replies (~6.4 KiB) + trailing DA1 while 0x03 is deferred:
        //    must borrow unused ordinary capacity and drop zero replies.
        let mut q_burst = WindowsStartupWriteQueue::new(t0);
        assert_eq!(
            q_burst.enqueue(b"\x03", t0, cap, query_reserve, control_reserve, false),
            Ok(true)
        );
        for i in 0..256 {
            let reply = format!("\x1b]4;{i};rgb:ffff/ffff/ffff\x07");
            assert_eq!(
                q_burst.enqueue(reply.as_bytes(), t0, cap, query_reserve, control_reserve, false),
                Ok(false),
                "OSC 4 reply {i} should be admitted via borrowed ordinary capacity"
            );
        }
        assert_eq!(
            q_burst.enqueue(b"\x1b[?1;0c", t0, cap, query_reserve, control_reserve, false),
            Ok(false)
        );
        let mut count = 0usize;
        let mut last = Vec::new();
        while let NextWriteAction::Write(chunk) = q_burst.next_action(t0, cap) {
            count += 1;
            last = chunk;
        }
        assert_eq!(count, 257);
        assert_eq!(last, b"\x1b[?1;0c");
        assert!(matches!(q_burst.next_action(t0, cap), NextWriteAction::Wait(_)));

        // 3. Pre-interrupt reply ordering, untorn 8206-byte XTVERSION, and pre-interrupt DA1 at 16 MiB:
        //    CPR -> SIGINT -> DA1 (and CPR -> raw ETX -> DA1) must drain CPR -> DA1 -> ETX at both deadlines.
        for (use_raw_etx, use_visible_settle) in [(false, false), (false, true), (true, false)] {
            let mut q_ord = WindowsStartupWriteQueue::new(t0);
            assert_eq!(
                q_ord.enqueue(b"\x1b[1;2R", t0, cap, query_reserve, control_reserve, false),
                Ok(true)
            );
            assert_eq!(
                q_ord.enqueue(b"\x03", t0, cap, query_reserve, control_reserve, !use_raw_etx),
                Ok(false)
            );
            assert_eq!(
                q_ord.enqueue(b"\x1b[?1;0c", t0, cap, query_reserve, control_reserve, false),
                Ok(false)
            );
            let t_ready = if use_visible_settle {
                assert!(q_ord.on_visible_output(t0 + Duration::from_millis(50)));
                t0 + Duration::from_millis(150)
            } else {
                t0 + WINDOWS_STARTUP_CTRL_C_GRACE
            };
            assert_eq!(q_ord.next_action(t_ready, cap), NextWriteAction::Write(b"\x1b[1;2R".to_vec()));
            assert_eq!(q_ord.next_action(t_ready, cap), NextWriteAction::Write(b"\x1b[?1;0c".to_vec()));
            assert_eq!(q_ord.next_action(t_ready, cap), NextWriteAction::Write(vec![0x03]));
            assert_eq!(q_ord.next_action(t_ready, cap), NextWriteAction::Idle);
        }

        // Untorn 8206-byte XTVERSION accepted before SIGINT drains completely before SIGINT.
        let mut q_xt = WindowsStartupWriteQueue::new(t0);
        let mut big_xt = b"\x1bP>|".to_vec();
        big_xt.extend(std::iter::repeat_n(b'x', 8200));
        big_xt.extend_from_slice(b"\x1b\\");
        assert_eq!(big_xt.len(), 8206);
        assert!(is_terminal_query_reply(&big_xt));
        assert_eq!(q_xt.enqueue(&big_xt, t0, cap, query_reserve, control_reserve, false), Ok(true));
        let xt_s0 = q_xt.next_action(t0, cap);
        assert!(matches!(xt_s0, NextWriteAction::Write(ref b) if b.len() == WINDOWS_WRITE_SLICE_BYTES));
        assert_eq!(q_xt.enqueue(b"\x03", t0, cap, query_reserve, control_reserve, true), Ok(false));
        let t_ready = t0 + WINDOWS_STARTUP_CTRL_C_GRACE;
        let xt_s1 = q_xt.next_action(t_ready, cap);
        assert!(matches!(xt_s1, NextWriteAction::Write(ref b) if b.len() == 8206 - WINDOWS_WRITE_SLICE_BYTES));
        assert_eq!(q_xt.next_action(t_ready, cap), NextWriteAction::Write(vec![0x03]));

        // DA1 accepted via query reserve even when 16 MiB ordinary paste is queued with NO interrupt yet.
        let mut q_full = WindowsStartupWriteQueue::new(t0);
        let full_paste = vec![b'a'; cap];
        assert_eq!(q_full.enqueue(&full_paste, t0, cap, query_reserve, control_reserve, false), Ok(true));
        assert_eq!(q_full.enqueue(b"\x1b[?1;0c", t0, cap, query_reserve, control_reserve, false), Ok(false));
    }
}
