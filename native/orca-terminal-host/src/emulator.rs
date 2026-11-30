use crate::protocol::{
    RuntimeTerminalProjection, TerminalModes, TerminalOscLinkRange, TerminalSnapshot,
    TerminalVisibleProjectionSnapshot,
};
use alacritty_terminal::event::{Event as TermEvent, EventListener};
use alacritty_terminal::grid::{Dimensions, Scroll};
use alacritty_terminal::index::{Column, Line};
use alacritty_terminal::term::cell::Flags as CellFlags;
use alacritty_terminal::term::{Config as TermConfig, Term, TermMode};
use alacritty_terminal::vte::ansi::{Color, NamedColor, Processor};
use std::fmt::Write as _;
use std::sync::{Arc, Mutex};

const DEFAULT_SCROLLBACK_LINES: usize = 5000;

#[derive(Clone, Default)]
struct EmulatorEventSink {
    pty_replies: Arc<Mutex<Vec<String>>>,
    title: Arc<Mutex<Option<String>>>,
}

impl EventListener for EmulatorEventSink {
    fn send_event(&self, event: TermEvent) {
        match event {
            TermEvent::PtyWrite(reply) => {
                if let Ok(mut replies) = self.pty_replies.lock() {
                    replies.push(reply);
                }
            }
            TermEvent::Title(new_title) => {
                if let Ok(mut title) = self.title.lock() {
                    *title = Some(new_title);
                }
            }
            TermEvent::ResetTitle => {
                if let Ok(mut title) = self.title.lock() {
                    *title = None;
                }
            }
            _ => {}
        }
    }
}

struct TermSize {
    cols: usize,
    rows: usize,
}

impl Dimensions for TermSize {
    fn total_lines(&self) -> usize {
        self.rows
    }
    fn screen_lines(&self) -> usize {
        self.rows
    }
    fn columns(&self) -> usize {
        self.cols
    }
}

pub struct HeadlessEmulator {
    term: Term<EmulatorEventSink>,
    processor: Processor,
    sink: EmulatorEventSink,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    osc_buf: Vec<u8>,
    in_osc: bool,
    osc_esc_pending: bool,
    suppress_color_query_replies: bool,
    saved_normal_scrollback_ansi: String,
    alt_scan_tail: Vec<u8>,
}

impl HeadlessEmulator {
    pub fn new(cols: u16, rows: u16, initial_cwd: Option<String>) -> Self {
        let cols = cols.max(1);
        let rows = rows.max(1);
        let sink = EmulatorEventSink::default();
        let config = TermConfig {
            scrolling_history: DEFAULT_SCROLLBACK_LINES,
            kitty_keyboard: true,
            ..TermConfig::default()
        };
        let size = TermSize {
            cols: cols as usize,
            rows: rows as usize,
        };
        let term = Term::new(config, &size, sink.clone());
        Self {
            term,
            processor: Processor::new(),
            sink,
            cols,
            rows,
            cwd: initial_cwd,
            osc_buf: Vec::new(),
            in_osc: false,
            osc_esc_pending: false,
            suppress_color_query_replies: false,
            saved_normal_scrollback_ansi: String::new(),
            alt_scan_tail: Vec::new(),
        }
    }

    pub fn set_suppress_color_query_replies(&mut self, suppress: bool) {
        self.suppress_color_query_replies = suppress;
    }

    /// Feeds raw PTY output bytes into the VT emulator and returns any terminal replies to write back.
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<String> {
        self.scan_osc_cwd(bytes);
        let was_alt = self.term.mode().contains(TermMode::ALT_SCREEN);
        if !was_alt {
            // Scan across chunk boundary using the last 7 bytes so split `\x1b[?1049h` is caught.
            let tail_len = self.alt_scan_tail.len();
            let mut combined = Vec::with_capacity(tail_len + bytes.len());
            combined.extend_from_slice(&self.alt_scan_tail);
            combined.extend_from_slice(bytes);
            if let Some(pos) = find_alt_screen_enter(&combined) {
                let split_at = pos.saturating_sub(tail_len);
                if split_at > 0 {
                    self.processor.advance(&mut self.term, &bytes[..split_at]);
                }
                if !self.term.mode().contains(TermMode::ALT_SCREEN) {
                    let grid = self.term.grid();
                    let (normal_ansi, _) = serialize_grid_range(
                        grid,
                        -(grid.history_size() as i32),
                        grid.screen_lines() as i32,
                        grid.columns(),
                        true,
                    );
                    self.saved_normal_scrollback_ansi = normal_ansi;
                }
                self.processor.advance(&mut self.term, &bytes[split_at..]);
            } else {
                self.processor.advance(&mut self.term, bytes);
            }
            let keep = combined.len().min(7);
            self.alt_scan_tail.clear();
            self.alt_scan_tail
                .extend_from_slice(&combined[combined.len() - keep..]);
        } else {
            self.alt_scan_tail.clear();
            self.processor.advance(&mut self.term, bytes);
        }
        if !self.term.mode().contains(TermMode::ALT_SCREEN) {
            self.saved_normal_scrollback_ansi.clear();
        }
        let mut replies = self
            .sink
            .pty_replies
            .lock()
            .map(|mut q| std::mem::take(&mut *q))
            .unwrap_or_default();
        if self.suppress_color_query_replies {
            replies.retain(|r| !r.starts_with("\x1b]10;") && !r.starts_with("\x1b]11;"));
        }
        replies
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        let cols = cols.max(1);
        let rows = rows.max(1);
        self.cols = cols;
        self.rows = rows;
        let size = TermSize {
            cols: cols as usize,
            rows: rows as usize,
        };
        self.term.resize(size);
    }

    pub fn clear_scrollback(&mut self) {
        self.term.grid_mut().clear_history();
    }

    pub fn reset_input_modes(&mut self) {
        let reset = b"\x1b[?2004l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1l\x1b[<u";
        self.processor.advance(&mut self.term, reset);
    }

    pub fn cols(&self) -> u16 {
        self.cols
    }

    pub fn rows(&self) -> u16 {
        self.rows
    }

    pub fn cwd(&self) -> Option<String> {
        self.cwd.clone()
    }

    pub fn modes(&self) -> TerminalModes {
        let mode = *self.term.mode();
        let mouse_tracking_mode = if mode.contains(TermMode::MOUSE_MOTION) {
            Some("any")
        } else if mode.contains(TermMode::MOUSE_DRAG) {
            Some("drag")
        } else if mode.contains(TermMode::MOUSE_REPORT_CLICK) {
            Some("vt200")
        } else {
            Some("none")
        };
        let mouse_tracking = mouse_tracking_mode != Some("none");
        let sgr_mouse_mode = mode.contains(TermMode::SGR_MOUSE);
        let kitty_flags = kitty_keyboard_flags_from_mode(mode);

        TerminalModes {
            bracketed_paste: mode.contains(TermMode::BRACKETED_PASTE),
            mouse_tracking,
            mouse_tracking_mode,
            sgr_mouse_mode: Some(sgr_mouse_mode),
            sgr_mouse_pixels_mode: Some(false),
            application_cursor: mode.contains(TermMode::APP_CURSOR),
            alternate_screen: mode.contains(TermMode::ALT_SCREEN),
            kitty_keyboard_flags: if kitty_flags > 0 {
                Some(kitty_flags)
            } else {
                None
            },
            modify_other_keys: None,
        }
    }

    pub fn get_snapshot(&self, output_sequence: u64) -> TerminalSnapshot {
        let modes = self.modes();
        let grid = self.term.grid();
        let history_size = grid.history_size();
        let screen_lines = grid.screen_lines();
        let cols = grid.columns();

        let (snapshot_ansi, osc_links) = serialize_grid_range(
            grid,
            if modes.alternate_screen {
                0
            } else {
                -(history_size as i32)
            },
            screen_lines as i32,
            cols,
            self.term.mode().contains(TermMode::SHOW_CURSOR),
        );

        let rehydrate_sequences = build_rehydrate_sequences(&modes);
        let frame_restore_ansi = if modes.alternate_screen {
            let cursor = grid.cursor.point;
            let mut restore = String::from("\x1b[?1049h");
            restore.push_str(&rehydrate_sequences);
            let _ = write!(restore, "\x1b[{};{}H", cursor.line.0 + 1, cursor.column.0 + 1);
            if !self.term.mode().contains(TermMode::SHOW_CURSOR) {
                restore.push_str("\x1b[?25l");
            }
            Some(restore)
        } else {
            None
        };

        let scrollback_ansi = if modes.alternate_screen {
            self.saved_normal_scrollback_ansi.clone()
        } else {
            String::new()
        };
        let last_title = self.sink.title.lock().ok().and_then(|t| t.clone());
        TerminalSnapshot {
            snapshot_ansi,
            pending_escape_tail_ansi: None,
            scrollback_ansi,
            osc_links: if osc_links.is_empty() {
                None
            } else {
                Some(osc_links)
            },
            rehydrate_sequences,
            frame_restore_ansi,
            cwd: self.cwd.clone(),
            modes,
            cols: self.cols,
            rows: self.rows,
            scrollback_lines: history_size,
            last_title,
            output_sequence: Some(output_sequence),
        }
    }

    pub fn get_visible_projection_snapshot(
        &self,
        output_sequence: u64,
    ) -> TerminalVisibleProjectionSnapshot {
        let modes = self.modes();
        let grid = self.term.grid();
        let screen_lines = grid.screen_lines();
        let cols = grid.columns();
        let mut lines = Vec::with_capacity(screen_lines);
        for line_idx in 0..(screen_lines as i32) {
            let row = &grid[Line(line_idx)];
            let mut text = String::with_capacity(cols);
            for c in 0..cols {
                let cell = &row[Column(c)];
                if cell.flags.contains(CellFlags::WIDE_CHAR_SPACER) {
                    continue;
                }
                text.push(cell.c);
                if let Some(zw) = cell.zerowidth() {
                    for &ch in zw {
                        text.push(ch);
                    }
                }
            }
            lines.push(text.trim_end_matches(' ').to_string());
        }
        while lines.last().is_some_and(|l| l.is_empty()) {
            lines.pop();
        }
        let last_title = self.sink.title.lock().ok().and_then(|t| t.clone());
        TerminalVisibleProjectionSnapshot {
            cols: self.cols,
            rows: self.rows,
            cwd: self.cwd.clone(),
            modes,
            last_title,
            visible_projection: RuntimeTerminalProjection { lines },
            output_sequence,
        }
    }

    pub fn scroll_to_bottom(&mut self) {
        self.term.scroll_display(Scroll::Bottom);
    }

    fn scan_osc_cwd(&mut self, bytes: &[u8]) {
        for &b in bytes {
            if self.in_osc {
                if self.osc_esc_pending {
                    self.osc_esc_pending = false;
                    if b == b'\\' {
                        self.finish_osc();
                        self.in_osc = false;
                        continue;
                    }
                    self.osc_buf.push(0x1b);
                }
                if b == 0x07 {
                    self.finish_osc();
                    self.in_osc = false;
                } else if b == 0x1b {
                    self.osc_esc_pending = true;
                } else if self.osc_buf.len() < 4096 {
                    self.osc_buf.push(b);
                } else {
                    self.in_osc = false;
                    self.osc_buf.clear();
                }
            } else if self.osc_esc_pending {
                self.osc_esc_pending = false;
                if b == b']' {
                    self.in_osc = true;
                    self.osc_buf.clear();
                }
            } else if b == 0x1b {
                self.osc_esc_pending = true;
            }
        }
    }

    fn finish_osc(&mut self) {
        if let Ok(text) = std::str::from_utf8(&self.osc_buf) {
            if let Some(rest) = text.strip_prefix("7;") {
                if let Some(path) = parse_osc7_file_uri(rest) {
                    self.cwd = Some(path);
                }
            }
        }
        self.osc_buf.clear();
    }
}

fn find_alt_screen_enter(bytes: &[u8]) -> Option<usize> {
    const SEQS: &[&[u8]] = &[b"\x1b[?1049h", b"\x1b[?1047h", b"\x1b[?47h"];
    let mut best: Option<usize> = None;
    for seq in SEQS {
        if let Some(pos) = bytes.windows(seq.len()).position(|w| w == *seq) {
            best = Some(best.map_or(pos, |b| b.min(pos)));
        }
    }
    best
}

fn parse_osc7_file_uri(uri: &str) -> Option<String> {
    let without_scheme = uri.strip_prefix("file://")?;
    let slash_idx = without_scheme.find('/')?;
    let encoded_path = &without_scheme[slash_idx..];
    let mut out = Vec::with_capacity(encoded_path.len());
    let bytes = encoded_path.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).ok()
}

fn kitty_keyboard_flags_from_mode(mode: TermMode) -> u32 {
    let mut flags = 0u32;
    if mode.contains(TermMode::DISAMBIGUATE_ESC_CODES) {
        flags |= 1;
    }
    if mode.contains(TermMode::REPORT_EVENT_TYPES) {
        flags |= 2;
    }
    if mode.contains(TermMode::REPORT_ALTERNATE_KEYS) {
        flags |= 4;
    }
    if mode.contains(TermMode::REPORT_ALL_KEYS_AS_ESC) {
        flags |= 8;
    }
    if mode.contains(TermMode::REPORT_ASSOCIATED_TEXT) {
        flags |= 16;
    }
    flags
}

fn build_rehydrate_sequences(modes: &TerminalModes) -> String {
    let mut seq = String::from("\x1b[0m");
    if modes.alternate_screen {
        seq.push_str("\x1b[?1049h");
    }
    if modes.bracketed_paste {
        seq.push_str("\x1b[?2004h");
    }
    if modes.application_cursor {
        seq.push_str("\x1b[?1h");
    }
    match modes.mouse_tracking_mode {
        Some("vt200") => seq.push_str("\x1b[?1000h"),
        Some("drag") => seq.push_str("\x1b[?1002h"),
        Some("any") => seq.push_str("\x1b[?1003h"),
        _ => {}
    }
    if modes.sgr_mouse_mode == Some(true) {
        seq.push_str("\x1b[?1006h");
    }
    if let Some(flags) = modes.kitty_keyboard_flags {
        if flags > 0 {
            let _ = write!(seq, "\x1b[={flags};1u");
        }
    }
    seq
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct CellStyle {
    fg: Color,
    bg: Color,
    flags: CellFlags,
}

impl Default for CellStyle {
    fn default() -> Self {
        Self {
            fg: Color::Named(NamedColor::Foreground),
            bg: Color::Named(NamedColor::Background),
            flags: CellFlags::empty(),
        }
    }
}

fn serialize_grid_range(
    grid: &alacritty_terminal::grid::Grid<alacritty_terminal::term::cell::Cell>,
    start_line: i32,
    end_line: i32,
    cols: usize,
    show_cursor: bool,
) -> (String, Vec<TerminalOscLinkRange>) {
    let mut out = String::new();
    let mut links = Vec::new();
    let mut cur_style = CellStyle::default();
    let mut cur_uri: Option<String> = None;

    let style_mask = CellFlags::BOLD
        | CellFlags::DIM
        | CellFlags::ITALIC
        | CellFlags::UNDERLINE
        | CellFlags::INVERSE
        | CellFlags::HIDDEN
        | CellFlags::STRIKEOUT;

    for (row_idx, line_idx) in (start_line..end_line).enumerate() {
        let row = &grid[Line(line_idx)];
        let is_wrapped = cols > 0 && row[Column(cols - 1)].flags.contains(CellFlags::WRAPLINE);

        // Trim trailing default empty cells on unwrapped lines to keep snapshots compact.
        let mut last_col = 0usize;
        if is_wrapped {
            last_col = cols;
        } else {
            for c in (0..cols).rev() {
                let cell = &row[Column(c)];
                if cell.c != ' '
                    || cell.bg != Color::Named(NamedColor::Background)
                    || cell.flags.intersects(style_mask)
                    || cell.hyperlink().is_some()
                {
                    last_col = c + 1;
                    break;
                }
            }
        }

        let mut active_link_start: Option<(usize, String)> = None;
        for c in 0..last_col {
            let cell = &row[Column(c)];
            if cell.flags.contains(CellFlags::WIDE_CHAR_SPACER) {
                continue;
            }
            let cell_uri = cell.hyperlink().map(|h| h.uri().to_string());
            if cell_uri != cur_uri {
                if let Some((start_c, uri)) = active_link_start.take() {
                    links.push(TerminalOscLinkRange {
                        row: row_idx,
                        start_col: start_c,
                        end_col: c,
                        uri,
                    });
                }
                if let Some(ref uri) = cell_uri {
                    let _ = write!(out, "\x1b]8;;{uri}\x1b\\");
                    active_link_start = Some((c, uri.clone()));
                } else {
                    out.push_str("\x1b]8;;\x1b\\");
                }
                cur_uri = cell_uri;
            }

            let style = CellStyle {
                fg: cell.fg,
                bg: cell.bg,
                flags: cell.flags & style_mask,
            };
            if style != cur_style {
                write_sgr(&mut out, style);
                cur_style = style;
            }
            out.push(cell.c);
            if let Some(zw) = cell.zerowidth() {
                for &ch in zw {
                    out.push(ch);
                }
            }
        }
        if let Some((start_c, uri)) = active_link_start.take() {
            links.push(TerminalOscLinkRange {
                row: row_idx,
                start_col: start_c,
                end_col: last_col,
                uri,
            });
        }
        if cur_uri.is_some() {
            out.push_str("\x1b]8;;\x1b\\");
            cur_uri = None;
        }
        if line_idx + 1 < end_line && !is_wrapped {
            if cur_style != CellStyle::default() {
                out.push_str("\x1b[0m");
                cur_style = CellStyle::default();
            }
            out.push_str("\r\n");
        }
    }

    if cur_style != CellStyle::default() {
        out.push_str("\x1b[0m");
    }
    let cursor = grid.cursor.point;
    let _ = write!(out, "\x1b[{};{}H", cursor.line.0 + 1, cursor.column.0 + 1);
    if !show_cursor {
        out.push_str("\x1b[?25l");
    }
    (out, links)
}

fn write_sgr(out: &mut String, style: CellStyle) {
    out.push_str("\x1b[0");
    if style.flags.contains(CellFlags::BOLD) {
        out.push_str(";1");
    }
    if style.flags.contains(CellFlags::DIM) {
        out.push_str(";2");
    }
    if style.flags.contains(CellFlags::ITALIC) {
        out.push_str(";3");
    }
    if style.flags.contains(CellFlags::UNDERLINE) {
        out.push_str(";4");
    }
    if style.flags.contains(CellFlags::INVERSE) {
        out.push_str(";7");
    }
    if style.flags.contains(CellFlags::HIDDEN) {
        out.push_str(";8");
    }
    if style.flags.contains(CellFlags::STRIKEOUT) {
        out.push_str(";9");
    }
    write_color(out, style.fg, true);
    write_color(out, style.bg, false);
    out.push('m');
}

fn write_color(out: &mut String, color: Color, is_fg: bool) {
    match color {
        Color::Named(named) => {
            if let Some(code) = named_color_sgr(named, is_fg) {
                let _ = write!(out, ";{code}");
            }
        }
        Color::Indexed(idx) => {
            let prefix = if is_fg { 38 } else { 48 };
            let _ = write!(out, ";{prefix};5;{idx}");
        }
        Color::Spec(rgb) => {
            let prefix = if is_fg { 38 } else { 48 };
            let _ = write!(out, ";{prefix};2;{};{};{}", rgb.r, rgb.g, rgb.b);
        }
    }
}

fn named_color_sgr(named: NamedColor, is_fg: bool) -> Option<u8> {
    let base: u8 = if is_fg { 30 } else { 40 };
    let bright: u8 = if is_fg { 90 } else { 100 };
    match named {
        NamedColor::Black => Some(base),
        NamedColor::Red => Some(base + 1),
        NamedColor::Green => Some(base + 2),
        NamedColor::Yellow => Some(base + 3),
        NamedColor::Blue => Some(base + 4),
        NamedColor::Magenta => Some(base + 5),
        NamedColor::Cyan => Some(base + 6),
        NamedColor::White => Some(base + 7),
        NamedColor::BrightBlack => Some(bright),
        NamedColor::BrightRed => Some(bright + 1),
        NamedColor::BrightGreen => Some(bright + 2),
        NamedColor::BrightYellow => Some(bright + 3),
        NamedColor::BrightBlue => Some(bright + 4),
        NamedColor::BrightMagenta => Some(bright + 5),
        NamedColor::BrightCyan => Some(bright + 6),
        NamedColor::BrightWhite => Some(bright + 7),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emulator_captures_sgr_osc7_osc8_alt_screen_and_kitty_modes() {
        let mut emu = HeadlessEmulator::new(80, 24, None);
        emu.feed(b"\x1b]7;file://localhost/tmp/my%20repo\x07");
        emu.feed(b"\x1b]2;Orca Test Title\x07");
        emu.feed(b"\x1b[32mhello\x1b[0m \x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\");
        emu.feed(b"\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[>1u");

        let snap = emu.get_snapshot(123);
        assert_eq!(snap.cwd.as_deref(), Some("/tmp/my repo"));
        assert_eq!(snap.last_title.as_deref(), Some("Orca Test Title"));
        assert!(snap.modes.bracketed_paste);
        assert!(snap.modes.mouse_tracking);
        assert_eq!(snap.modes.sgr_mouse_mode, Some(true));
        assert_eq!(snap.modes.kitty_keyboard_flags, Some(1));
        assert!(snap.snapshot_ansi.contains("hello"));
        assert!(snap.snapshot_ansi.contains("https://example.com"));
        let links = snap.osc_links.expect("osc links");
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].uri, "https://example.com");
        assert_eq!(snap.output_sequence, Some(123));

        // Switch to alternate screen and verify frameRestoreAnsi + scrollbackAnsi are emitted.
        emu.feed(b"\x1b[?1049hALT SCREEN");
        let alt_snap = emu.get_snapshot(140);
        assert!(alt_snap.modes.alternate_screen);
        assert!(alt_snap.frame_restore_ansi.is_some());
        assert!(alt_snap.snapshot_ansi.contains("ALT SCREEN"));
        assert!(alt_snap.scrollback_ansi.contains("hello"));

        // Visible projection snapshot returns trimmed screen lines.
        let proj = emu.get_visible_projection_snapshot(140);
        assert_eq!(proj.output_sequence, 140);
        assert!(proj
            .visible_projection
            .lines
            .iter()
            .any(|l| l.contains("ALT SCREEN")));
    }
}
