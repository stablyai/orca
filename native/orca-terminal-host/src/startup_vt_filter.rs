//! Streaming VT sequence filter used on Windows ConPTY to detect the child's first visible
//! output (ignoring ConPTY's own startup CSI/OSC framing) and to recognize terminal query replies
//! (such as DA1 `\x1b[?1;0c`) that must bypass deferred startup Ctrl+C writes.

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum VtScanState {
    #[default]
    Normal,
    Esc,
    EscIntermediate,
    Csi,
    Osc,
    OscEsc,
    StringSeq,
    StringSeqEsc,
}

/// Stateful streaming scanner that returns `true` once any visible non-whitespace character
/// appears outside ANSI/ECMA-48 escape sequences (CSI, OSC, DCS/PM/APC/SOS, 2-byte ESC).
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
            VtScanState::Normal => match b {
                0x1B => {
                    self.state = VtScanState::Esc;
                    false
                }
                0x21..=0x7E | 0x80..=0xFF => true,
                _ => false,
            },
            VtScanState::Esc => {
                self.step_esc(b);
                false
            }
            VtScanState::EscIntermediate => {
                match b {
                    0x20..=0x2F => {}
                    0x1B => self.state = VtScanState::Esc,
                    _ => self.state = VtScanState::Normal,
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
                    0x07 | 0x18 | 0x1A => self.state = VtScanState::Normal,
                    0x1B => self.state = VtScanState::OscEsc,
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
            VtScanState::StringSeq => {
                match b {
                    0x18 | 0x1A => self.state = VtScanState::Normal,
                    0x1B => self.state = VtScanState::StringSeqEsc,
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
        }
    }

    fn step_esc(&mut self, b: u8) {
        self.state = match b {
            b'[' => VtScanState::Csi,
            b']' => VtScanState::Osc,
            b'P' | b'X' | b'^' | b'_' => VtScanState::StringSeq,
            0x20..=0x2F => VtScanState::EscIntermediate,
            0x1B => VtScanState::Esc,
            _ => VtScanState::Normal,
        };
    }
}

/// Returns `true` when `bytes` consists solely of one or more complete terminal query responses
/// (DA1/DA2 `\x1b[...c`, CPR `\x1b[...R`, DECRQM `\x1b[...y`, DSR `\x1b[...n`, window/focus
/// `\x1b[...t`/`I`/`O`, or OSC replies `\x1b]...\x07|\x1b\\`) with no `0x03` byte.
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
                i += 2;
                while i < bytes.len() && (0x20..=0x3F).contains(&bytes[i]) {
                    i += 1;
                }
                if i >= bytes.len() {
                    return false;
                }
                let final_byte = bytes[i];
                if !matches!(final_byte, b'c' | b'R' | b'y' | b'n' | b't' | b'I' | b'O') {
                    return false;
                }
                i += 1;
                saw_seq = true;
            }
            b']' => {
                i += 2;
                let mut closed = false;
                while i < bytes.len() {
                    if bytes[i] == 0x07 {
                        i += 1;
                        closed = true;
                        break;
                    }
                    if bytes[i] == 0x1B && i + 1 < bytes.len() && bytes[i + 1] == b'\\' {
                        i += 2;
                        closed = true;
                        break;
                    }
                    if bytes[i] == 0x1B {
                        return false;
                    }
                    i += 1;
                }
                if !closed {
                    return false;
                }
                saw_seq = true;
            }
            _ => return false,
        }
    }
    saw_seq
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
        // OSC title split across ESC and backslash ST terminator.
        assert!(!scanner.feed(b"\x1b]0;C:\\Windows\\System32"));
        assert!(!scanner.feed(b"\\cmd.exe\x1b"));
        assert!(!scanner.feed(b"\\\x1b[2"));
        assert!(!scanner.feed(b"J "));
        assert!(scanner.feed(b"C"));
    }

    #[test]
    fn detects_utf8_visible_output() {
        let mut scanner = StartupVisibleOutputScanner::default();
        assert!(!scanner.feed(b"\x1b[?25h"));
        assert!(scanner.feed("❯ ".as_bytes()));
    }

    #[test]
    fn classifies_terminal_query_replies_without_reordering_user_input() {
        assert!(is_terminal_query_reply(b"\x1b[?1;0c"));
        assert!(is_terminal_query_reply(b"\x1b[1;1R"));
        assert!(is_terminal_query_reply(b"\x1b[?1;0c\x1b[1;1R"));
        assert!(is_terminal_query_reply(b"\x1b[I"));
        assert!(is_terminal_query_reply(b"\x1b]11;rgb:0000/0000/0000\x07"));
        assert!(is_terminal_query_reply(b"\x1b]10;rgb:ffff/ffff/ffff\x1b\\"));

        assert!(!is_terminal_query_reply(b""));
        assert!(!is_terminal_query_reply(b"\x03"));
        assert!(!is_terminal_query_reply(b"\x1b[?1;0c\x03"));
        assert!(!is_terminal_query_reply(b"\x1b[A"));
        assert!(!is_terminal_query_reply(b"echo hi\r"));
        assert!(!is_terminal_query_reply(b"\x1b[?1;0cfoo"));
        assert!(!is_terminal_query_reply(b"\x1b]10;unterminated"));
    }
}
