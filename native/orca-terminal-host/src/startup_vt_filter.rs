//! Streaming VT sequence filter and startup write queue used on Windows ConPTY to:
//! 1. Detect the child's first visible output while ignoring ConPTY's own startup framing
//!    (CSI, OSC window titles, DCS/PM/APC/SOS, 2-byte ESC, UTF-8 BOM, C0/C1 controls).
//! 2. Recognize terminal query replies (DA1/DA2/DA3, CPR, DECRQM, DSR, XTWINOPS, focus,
//!    Kitty keyboard/graphics, DCS XTVERSION/DECRQSS/XTGETTCAP, OSC color/clipboard replies)
//!    that must bypass deferred startup Ctrl+C writes so ConPTY never stalls.
//! 3. Manage O(1) startup write ordering, priority SIGINT preemption, 8 KiB write slicing,
//!    and control-headroom admission.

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
                } else {
                    // Previous 0xEF was not a UTF-8 BOM; it started a visible code point.
                    self.state = VtScanState::Normal;
                    true
                }
            }
            VtScanState::Bom2 => {
                self.state = VtScanState::Normal;
                if b == 0xBF {
                    false
                } else {
                    // Previous 0xEF 0xBB was not a UTF-8 BOM; it started a visible code point.
                    true
                }
            }
            VtScanState::Utf8C1Lead => match b {
                // UTF-8 C1 controls U+0080..=U+009F and NBSP U+00A0.
                0x9B => {
                    self.state = VtScanState::Csi;
                    false
                }
                0x9D => {
                    self.state = VtScanState::Osc;
                    false
                }
                0x90 | 0x98 | 0x9E | 0x9F => {
                    self.state = VtScanState::StringSeq;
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
                match b {
                    0x40..=0x7E | 0x18 | 0x1A => self.state = VtScanState::Normal,
                    0x1B => self.state = VtScanState::Esc,
                    _ => {}
                }
                false
            }
            VtScanState::Osc => {
                match b {
                    0x07 | 0x18 | 0x1A | 0x9C => self.state = VtScanState::Normal,
                    0x1B => self.state = VtScanState::OscEsc,
                    0xC2 => self.state = VtScanState::OscC2,
                    _ => {}
                }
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
                match b {
                    0x9C | 0x07 | 0x18 | 0x1A => self.state = VtScanState::Normal,
                    0x1B => self.state = VtScanState::OscEsc,
                    0xC2 => {}
                    _ => self.state = VtScanState::Osc,
                }
                false
            }
            VtScanState::StringSeq => {
                match b {
                    0x18 | 0x1A | 0x9C => self.state = VtScanState::Normal,
                    0x1B => self.state = VtScanState::StringSeqEsc,
                    0xC2 => self.state = VtScanState::StringSeqC2,
                    _ => {}
                }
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
                match b {
                    0x9C | 0x18 | 0x1A => self.state = VtScanState::Normal,
                    0x1B => self.state = VtScanState::StringSeqEsc,
                    0xC2 => {}
                    _ => self.state = VtScanState::StringSeq,
                }
                false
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
                false
            }
            0x9D => {
                self.state = VtScanState::Osc;
                false
            }
            0x90 | 0x98 | 0x9E | 0x9F => {
                self.state = VtScanState::StringSeq;
                false
            }
            0x80..=0x9F => false,
            // Printable ASCII (excluding space/DEL) and non-C1 UTF-8 lead bytes.
            0x21..=0x7E | 0xA0..=0xFF => true,
            _ => false,
        }
    }

    fn step_esc(&mut self, b: u8) {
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
        self.state = match b {
            0x9B => VtScanState::Csi,
            0x9D => VtScanState::Osc,
            0x90 | 0x98 | 0x9E | 0x9F => VtScanState::StringSeq,
            _ => VtScanState::Normal,
        };
    }
}

fn is_ascii_digits_and_semicolons(bytes: &[u8]) -> bool {
    !bytes.is_empty() && bytes.iter().all(|&b| b.is_ascii_digit() || b == b';')
}

fn parse_two_positive_ints(bytes: &[u8]) -> Option<(u32, u32)> {
    let sep = bytes.iter().position(|&b| b == b';')?;
    let a = std::str::from_utf8(&bytes[..sep]).ok()?.parse::<u32>().ok()?;
    let b = std::str::from_utf8(&bytes[sep + 1..])
        .ok()?
        .parse::<u32>()
        .ok()?;
    if a == 0 || b == 0 {
        return None;
    }
    Some((a, b))
}

fn is_valid_csi_query_reply(params: &[u8], final_byte: u8) -> bool {
    match final_byte {
        // DA1 (`\x1b[?...c`), DA2 (`\x1b[>...c`), DA3 (`\x1b[=...c`).
        b'c' => {
            matches!(params.first(), Some(b'?' | b'>' | b'='))
                && is_ascii_digits_and_semicolons(&params[1..])
        }
        // CPR (`\x1b[row;colR`) and DECXCPR (`\x1b[?row;colR`).
        // Exclude `\x1b[1;2R`..`\x1b[1;16R` which collide with modified F3 key events.
        b'R' => {
            if let Some(rest) = params.strip_prefix(b"?") {
                parse_two_positive_ints(rest).is_some()
            } else if let Some((row, col)) = parse_two_positive_ints(params) {
                !(row == 1 && (2..=16).contains(&col))
            } else {
                false
            }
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
            !mode.is_empty()
                && mode.iter().all(u8::is_ascii_digit)
                && matches!(status, b"0" | b"1" | b"2" | b"3" | b"4")
        }
        // DSR (`\x1b[0n`, `\x1b[3n`, `\x1b[?digits;...n`).
        b'n' => {
            if let Some(rest) = params.strip_prefix(b"?") {
                is_ascii_digits_and_semicolons(rest)
            } else {
                matches!(params, b"0" | b"3")
            }
        }
        // XTWINOPS window reports (`\x1b[1t`, `\x1b[2t`, `\x1b[4;h;wt`, `\x1b[8;r;ct`, etc.).
        b't' => {
            is_ascii_digits_and_semicolons(params)
                && matches!(params.first(), Some(b'1'..=b'9'))
                && (params.len() == 1 || params[1] == b';')
        }
        // FocusIn (`\x1b[I`) and FocusOut (`\x1b[O`) carry no parameters.
        b'I' | b'O' => params.is_empty(),
        // Kitty keyboard flags reply (`\x1b[?<flags>u`). Plain CSI-u key events lack `?`.
        b'u' => {
            let Some(rest) = params.strip_prefix(b"?") else {
                return false;
            };
            !rest.is_empty() && rest.iter().all(u8::is_ascii_digit)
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
    // Require printable ASCII body so malformed control payloads cannot bypass FIFO.
    if body.is_empty() || !body.iter().all(|&b| (0x20..=0x7E).contains(&b)) {
        return false;
    }
    let Some(sep) = body.iter().position(|&b| b == b';') else {
        return false;
    };
    let Ok(code) = std::str::from_utf8(&body[..sep])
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
            let idx = &rest[..sep2];
            let color = &rest[sep2 + 1..];
            !idx.is_empty() && idx.iter().all(u8::is_ascii_digit) && is_valid_color_spec(color)
        }
        // OSC 10..=19 dynamic color replies: `10;rgb:...`, `11;rgb:...`, etc.
        10..=19 => is_valid_color_spec(rest),
        // OSC 52 clipboard query reply: `52;<selection>;<base64>` (empty payload is valid; `?` is a query)
        52 => {
            let Some(sep2) = rest.iter().position(|&b| b == b';') else {
                return false;
            };
            let sel = &rest[..sep2];
            let payload = &rest[sep2 + 1..];
            sel.iter().all(|b| b.is_ascii_alphabetic())
                && payload != b"?"
                && payload
                    .iter()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
        }
        _ => false,
    }
}

fn is_valid_dcs_query_reply(body: &[u8]) -> bool {
    if body.is_empty() || !body.iter().all(|&b| (0x20..=0x7E).contains(&b)) {
        return false;
    }
    // XTVERSION (`>|...`), DA3 (`!|...`), DECRQSS (`0$r...` / `1$r...`), XTGETTCAP (`0+r...` / `1+r...`).
    body.starts_with(b">|")
        || body.starts_with(b"!|")
        || body.starts_with(b"0$r")
        || body.starts_with(b"1$r")
        || body.starts_with(b"0+r")
        || body.starts_with(b"1+r")
}

fn is_valid_apc_query_reply(body: &[u8]) -> bool {
    // Kitty graphics reply: `\x1b_G<control>;<message>\x1b\\`.
    body.starts_with(b"G")
        && body.contains(&b';')
        && body.iter().all(|&b| (0x20..=0x7E).contains(&b))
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

/// Returns `true` when `bytes` consists solely of one or more complete terminal query responses
/// with no `0x03` byte.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn is_terminal_query_reply(bytes: &[u8]) -> bool {
    if bytes.is_empty() || bytes.contains(&0x03) {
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
    /// Only startup-deferred chunks remain; wait up to this duration for readiness or new work.
    Wait(Duration),
    /// All queues are empty; the drainer can mark `draining = false` and exit.
    Idle,
}

/// O(1) Windows ConPTY write queue that holds early `0x03` (and subsequent FIFO writes) during
/// the startup grace window while letting non-ETX writes, terminal query replies, and
/// post-readiness `SIGINT` priority preemption proceed without quadratic scans or oversized writes.
#[cfg_attr(not(windows), allow(dead_code))]
pub struct WindowsStartupWriteQueue {
    immediate: VecDeque<Vec<u8>>,
    deferred: VecDeque<Vec<u8>>,
    deferred_priority_interrupt: VecDeque<Vec<u8>>,
    pub queued_bytes: usize,
    pub draining: bool,
    pub overflow_warned: bool,
    startup_ready: bool,
    startup_visible_seen: bool,
    startup_deadline: Instant,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl WindowsStartupWriteQueue {
    pub fn new(now: Instant) -> Self {
        Self {
            immediate: VecDeque::new(),
            deferred: VecDeque::new(),
            deferred_priority_interrupt: VecDeque::new(),
            queued_bytes: 0,
            draining: false,
            overflow_warned: false,
            startup_ready: false,
            startup_visible_seen: false,
            startup_deadline: now + WINDOWS_STARTUP_CTRL_C_GRACE,
        }
    }

    fn promote_deferred(&mut self) {
        self.startup_ready = true;
        // Preempt any remaining immediate bulk writes with deferred priority SIGINTs in FIFO order.
        while let Some(chunk) = self.deferred_priority_interrupt.pop_back() {
            self.immediate.push_front(chunk);
        }
        // Preserve FIFO of ordinary writes: pre-ETX immediate chunks stay before deferred ETX + tail.
        self.immediate.append(&mut self.deferred);
    }

    fn push_back_sliced(target: &mut VecDeque<Vec<u8>>, data: &[u8]) {
        for slice in data.chunks(WINDOWS_WRITE_SLICE_BYTES) {
            target.push_back(slice.to_vec());
        }
    }

    fn push_front_sliced(target: &mut VecDeque<Vec<u8>>, data: &[u8]) {
        for slice in data.chunks(WINDOWS_WRITE_SLICE_BYTES).rev() {
            target.push_front(slice.to_vec());
        }
    }

    /// Records the child's first visible output byte and shortens the startup deadline to the
    /// brief post-visible settle window. Returns `true` if waiters should be notified.
    pub fn on_visible_output(&mut self, now: Instant) -> bool {
        if self.startup_ready || self.startup_visible_seen {
            return false;
        }
        self.startup_visible_seen = true;
        let settle_deadline = now + WINDOWS_STARTUP_POST_VISIBLE_SETTLE;
        if settle_deadline < self.startup_deadline {
            self.startup_deadline = settle_deadline;
        }
        true
    }

    /// Enqueues `data` with O(1) amortized queue operations and 8 KiB chunk slicing.
    /// Returns `Ok(need_spawn)` or `Err(())` when the pending byte cap would be exceeded.
    pub fn enqueue(
        &mut self,
        data: &[u8],
        now: Instant,
        max_pending_bytes: usize,
        control_headroom_cap: usize,
        priority_front: bool,
    ) -> Result<bool, ()> {
        if !self.startup_ready && now >= self.startup_deadline {
            self.promote_deferred();
        }
        let is_query_reply = !self.startup_ready && !priority_front && is_terminal_query_reply(data);
        let effective_limit = if is_query_reply {
            max_pending_bytes.max(control_headroom_cap)
        } else {
            max_pending_bytes
        };
        if self.queued_bytes.saturating_add(data.len()) > effective_limit {
            return Err(());
        }
        self.queued_bytes += data.len();

        if self.startup_ready {
            if priority_front {
                Self::push_front_sliced(&mut self.immediate, data);
            } else {
                Self::push_back_sliced(&mut self.immediate, data);
            }
        } else if is_query_reply {
            // Always deliver terminal query replies ahead of deferred startup Ctrl+C so ConPTY never stalls.
            Self::push_back_sliced(&mut self.immediate, data);
        } else if priority_front {
            if data.contains(&0x03) {
                Self::push_back_sliced(&mut self.deferred_priority_interrupt, data);
            } else {
                Self::push_front_sliced(&mut self.immediate, data);
            }
        } else if !self.deferred.is_empty() {
            Self::push_back_sliced(&mut self.deferred, data);
        } else if let Some(ctrl_c_idx) = data.iter().position(|&b| b == 0x03) {
            Self::push_back_sliced(&mut self.immediate, &data[..ctrl_c_idx]);
            Self::push_back_sliced(&mut self.deferred, &data[ctrl_c_idx..]);
        } else {
            Self::push_back_sliced(&mut self.immediate, data);
        }

        if self.draining {
            Ok(false)
        } else {
            self.draining = true;
            Ok(true)
        }
    }

    pub fn next_action(&mut self, now: Instant, max_pending_bytes: usize) -> NextWriteAction {
        if !self.startup_ready && now >= self.startup_deadline {
            self.promote_deferred();
        }
        if let Some(chunk) = self.immediate.pop_front() {
            self.queued_bytes = self.queued_bytes.saturating_sub(chunk.len());
            if self.queued_bytes <= max_pending_bytes / 2 {
                self.overflow_warned = false;
            }
            return NextWriteAction::Write(chunk);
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
        self.immediate.clear();
        self.deferred.clear();
        self.deferred_priority_interrupt.clear();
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
    fn ignores_utf8_bom_c1_controls_and_esc_nul_del_and_handles_c1_st() {
        let mut scanner = StartupVisibleOutputScanner::default();
        // UTF-8 BOM split across chunks must not trigger readiness.
        assert!(!scanner.feed(b"\xEF\xBB"));
        assert!(!scanner.feed(b"\xBF"));
        // UTF-8 C1 CSI (\xC2\x9B 2 J) and NBSP (\xC2\xA0).
        assert!(!scanner.feed(b"\xC2\x9B2J\xC2\xA0"));
        // ESC followed by NUL or DEL stays in ESC state so following `[2J` is still CSI.
        assert!(!scanner.feed(b"\x1b\x00[2J\x1b\x7f[H"));
        // OSC terminated by UTF-8 C1 ST (\xC2\x9C) and 8-bit C1 ST (\x9C) must not hide prompt.
        assert!(!scanner.feed(b"\x1b]0;title\xC2\x9C"));
        assert!(!scanner.feed(b"\x1b]0;title2\x9C "));
        assert!(scanner.feed(b"P"));
    }

    #[test]
    fn detects_utf8_visible_output_including_non_bom_ef_and_non_c1_c2() {
        let mut scanner = StartupVisibleOutputScanner::default();
        assert!(!scanner.feed(b"\x1b[?25h"));
        assert!(scanner.feed("❯ ".as_bytes()));

        // U+00A1 (¡ = 0xC2 0xA1) is visible, not a C1 control.
        let mut s2 = StartupVisibleOutputScanner::default();
        assert!(s2.feed("¡".as_bytes()));

        // U+F000 (0xEF 0x80 0x80) starts with 0xEF but is not BOM.
        let mut s3 = StartupVisibleOutputScanner::default();
        assert!(s3.feed("\u{F000}".as_bytes()));
    }

    #[test]
    fn classifies_terminal_query_replies_strictly() {
        // Valid query replies.
        assert!(is_terminal_query_reply(b"\x1b[?1;0c"));
        assert!(is_terminal_query_reply(b"\x1b[>0;10;1c"));
        assert!(is_terminal_query_reply(b"\x1b[1;1R"));
        assert!(is_terminal_query_reply(b"\x1b[5;2R"));
        assert!(is_terminal_query_reply(b"\x1b[?1;2R"));
        assert!(is_terminal_query_reply(b"\x1b[?1;0c\x1b[1;1R"));
        assert!(is_terminal_query_reply(b"\x1b[?2004;2$y"));
        assert!(is_terminal_query_reply(b"\x1b[0n"));
        assert!(is_terminal_query_reply(b"\x1b[8;24;80t"));
        assert!(is_terminal_query_reply(b"\x1b[I"));
        assert!(is_terminal_query_reply(b"\x1b[O"));
        assert!(is_terminal_query_reply(b"\x1b[?1u"));
        assert!(is_terminal_query_reply(b"\x1b_Gi=31;OK\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1bP>|xterm.js(5.5)\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1bP1$r0m\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1bP1+r544E=787465726D\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1b]11;rgb:0000/0000/0000\x07"));
        assert!(is_terminal_query_reply(b"\x1b]10;rgb:ffff/ffff/ffff\x1b\\"));
        assert!(is_terminal_query_reply(b"\x1b]4;1;rgb:ff/00/00\x07"));
        assert!(is_terminal_query_reply(b"\x1b]52;c;aGVsbG8=\x1b\\"));

        // Must reject user input, modified F3, plain CSI-u keys, malformed OSC/CSI, and ETX.
        assert!(!is_terminal_query_reply(b""));
        assert!(!is_terminal_query_reply(b"\x03"));
        assert!(!is_terminal_query_reply(b"\x1b[?1;0c\x03"));
        assert!(!is_terminal_query_reply(b"\x1b[A"));
        assert!(!is_terminal_query_reply(b"\x1b[1;2R")); // Shift+F3
        assert!(!is_terminal_query_reply(b"\x1b[1;5R")); // Ctrl+F3
        assert!(!is_terminal_query_reply(b"\x1b[97u")); // Kitty key 'a'
        assert!(!is_terminal_query_reply(b"\x1b[1;5I")); // Non-focus CSI I
        assert!(!is_terminal_query_reply(b"\x1b[c")); // DA1 query, not reply
        assert!(!is_terminal_query_reply(b"echo hi\r"));
        assert!(!is_terminal_query_reply(b"\x1b[?1;0cfoo"));
        assert!(!is_terminal_query_reply(b"\x1b]10;unterminated"));
        assert!(!is_terminal_query_reply(b"\x1b]10;not-a-color\x07"));
        assert!(!is_terminal_query_reply(b"\x1b]10;rgb:not_hex\x07"));
        assert!(!is_terminal_query_reply(b"\x1b]0;window title\x07"));
        assert!(!is_terminal_query_reply(b"\x1b_Gno-semicolon\x1b\\"));
    }

    #[test]
    fn startup_queue_preempts_bulk_writes_with_priority_sigint_and_keeps_da1_headroom() {
        let t0 = Instant::now();
        let cap = 16 * 1024 * 1024;
        let headroom = cap + 64 * 1024;
        let mut q = WindowsStartupWriteQueue::new(t0);

        // Queue 64 KiB of normal input (8 slices of 8 KiB) before startup is ready.
        let bulk = vec![b'a'; 64 * 1024];
        assert_eq!(q.enqueue(&bulk, t0, cap, headroom, false), Ok(true));
        // Send priority SIGINT (`signal("INT")`) during startup.
        assert_eq!(q.enqueue(b"\x03", t0, cap, headroom, true), Ok(false));

        // First slice drains immediately while startup is still pending.
        let first = q.next_action(t0, cap);
        assert!(matches!(first, NextWriteAction::Write(ref b) if b.len() == WINDOWS_WRITE_SLICE_BYTES));

        // First visible output arrives: must NOT release SIGINT until post-visible settle elapses.
        assert!(q.on_visible_output(t0 + Duration::from_millis(50)));
        let second = q.next_action(t0 + Duration::from_millis(60), cap);
        assert!(matches!(second, NextWriteAction::Write(ref b) if b == &vec![b'a'; WINDOWS_WRITE_SLICE_BYTES]));

        // Once settle window elapses, priority SIGINT jumps ahead of the remaining 48 KiB.
        let third = q.next_action(t0 + Duration::from_millis(160), cap);
        assert_eq!(third, NextWriteAction::Write(vec![0x03]));

        // DA1 reply still admitted via headroom even when deferred input hits the 16 MiB cap.
        let mut q2 = WindowsStartupWriteQueue::new(t0);
        let max_deferred = vec![b'x'; cap - 1];
        assert_eq!(q2.enqueue(b"\x03", t0, cap, headroom, false), Ok(true));
        assert_eq!(q2.enqueue(&max_deferred, t0, cap, headroom, false), Ok(false));
        assert_eq!(q2.enqueue(b"y", t0, cap, headroom, false), Err(()));
        // DA1 bypasses deferred ETX and fits in control headroom.
        assert_eq!(q2.enqueue(b"\x1b[?1;0c", t0, cap, headroom, false), Ok(false));
        assert_eq!(q2.next_action(t0, cap), NextWriteAction::Write(b"\x1b[?1;0c".to_vec()));
    }

    #[test]
    fn startup_queue_slices_large_query_replies_and_preserves_fifo_across_readiness() {
        let t0 = Instant::now();
        let cap = 16 * 1024 * 1024;
        let headroom = cap + 64 * 1024;
        let mut q = WindowsStartupWriteQueue::new(t0);

        // Large valid OSC 52 reply (> 8 KiB) must be sliced to <= 8 KiB chunks.
        let mut osc52 = b"\x1b]52;c;".to_vec();
        osc52.extend(std::iter::repeat_n(b'A', 24_000));
        osc52.extend_from_slice(b"\x1b\\");
        assert!(is_terminal_query_reply(&osc52));
        assert_eq!(q.enqueue(b"\x03", t0, cap, headroom, false), Ok(true));
        assert_eq!(q.enqueue(&osc52, t0, cap, headroom, false), Ok(false));

        let mut reassembled = Vec::new();
        while let NextWriteAction::Write(chunk) = q.next_action(t0, cap) {
            assert!(chunk.len() <= WINDOWS_WRITE_SLICE_BYTES);
            reassembled.extend_from_slice(&chunk);
        }
        assert_eq!(reassembled, osc52);
        // Deferred ETX is still waiting until grace expires.
        assert!(matches!(q.next_action(t0, cap), NextWriteAction::Wait(_)));

        // After grace expires, a new write must land AFTER deferred ETX (no FIFO inversion).
        let t_ready = t0 + WINDOWS_STARTUP_CTRL_C_GRACE;
        assert_eq!(q.enqueue(b"after", t_ready, cap, headroom, false), Ok(false));
        assert_eq!(q.next_action(t_ready, cap), NextWriteAction::Write(vec![0x03]));
        assert_eq!(q.next_action(t_ready, cap), NextWriteAction::Write(b"after".to_vec()));
        assert_eq!(q.next_action(t_ready, cap), NextWriteAction::Idle);
    }

    #[test]
    fn startup_queue_handles_many_small_deferred_writes_in_linear_time() {
        let t0 = Instant::now();
        let cap = 16 * 1024 * 1024;
        let headroom = cap + 4 * 1024;
        let mut q = WindowsStartupWriteQueue::new(t0);
        assert_eq!(q.enqueue(b"\x03", t0, cap, headroom, false), Ok(true));
        for _ in 0..32_000 {
            assert_eq!(q.enqueue(b"x", t0, cap, headroom, false), Ok(false));
        }
        assert_eq!(q.queued_bytes, 32_001);
        let t_ready = t0 + WINDOWS_STARTUP_CTRL_C_GRACE;
        assert_eq!(q.next_action(t_ready, cap), NextWriteAction::Write(vec![0x03]));
        let mut drained = 0usize;
        while let NextWriteAction::Write(chunk) = q.next_action(t_ready, cap) {
            drained += chunk.len();
        }
        assert_eq!(drained, 32_000);
        assert_eq!(q.queued_bytes, 0);
    }
}
