const std = @import("std");
const base = @import("lib_vt.zig");
const vt_api = @import("terminal/c/main.zig").terminal;
const Handle = vt_api.Terminal;
const Screen = @import("terminal/Screen.zig");
pub const std_options = base.std_options;
pub const std_options_debug_io = base.std_options_debug_io;
pub const panic = base.panic;

export fn new_term(cols: u32, rows: u32, limit: u32) callconv(.c) Handle {
    if (cols < 2 or cols > 512 or rows < 2 or rows > 320 or limit > 50000) return null;
    var handle: Handle = null;
    if (vt_api.new(null, &handle, @intCast(cols), @intCast(rows)) != .success) return null;
    const bytes: usize = if (limit == 0) 0 else std.math.maxInt(usize);
    const lines: usize = if (limit == 0) 0 else @as(usize, limit) + 16384;
    if (vt_api.set(handle, .scrollback_max_bytes, &bytes) != .success or vt_api.set(handle, .scrollback_max_lines, &lines) != .success) {
        vt_api.free(handle);
        return null;
    }
    const t = vt_api.zigTerminal(handle).?;
    t.trial_cap = limit;
    return handle;
}

export fn close_term(handle: Handle) callconv(.c) void {
    vt_api.free(handle);
}

export fn compact_term(handle: Handle) callconv(.c) c_int {
    var state: vt_api.CompressionResult = undefined;
    if (vt_api.compress(handle, 0, &state) != .success) return -1;
    return @backingInt(state);
}

fn bound(t: *TermModel, exact: bool) bool {
    const p = t.screens.get(.primary) orelse return false;
    const over = (p.pages.total_rows - t.rows) -| t.trial_cap;
    if (over == 0) return true;
    var count = over;
    if (!exact) {
        count = 0;
        var page = p.pages.pages.first;
        while (page) |node| : (page = node.next) {
            const n = node.rows();
            if (n > over - count) break;
            count += n;
        }
        if (count == 0) return true;
    }
    p.eraseHistory(.{ .history = .{ .y = @intCast(count - 1) } });
    return p.pages.total_rows - t.rows == t.trial_cap + over - count;
}

export fn feed_native(handle: Handle, ptr: [*]const u8, len: u32) callconv(.c) c_int {
    const t = vt_api.zigTerminal(handle) orelse return -1;
    if (len > 0x00100000) return -1;
    var at: usize = 0;
    defer t.trial_warn &= 0xdfffffff;
    while (at < len) {
        const take = @min(len - at, 8192);
        var mark: vt_api.WriteStop = .{};
        const code = vt_api.vt_write_until(handle, ptr + at, take, @backingInt(vt_api.Boundary.apc_start), &mark);
        if (code != .success and code != .no_value) return -2;
        if (!bound(t, false)) return -3;
        if (code == .success) {
            if (mark.consumed > take) return -4;
            var before = at + mark.consumed;
            while (before > 0 and ptr[before - 1] != 27) before -= 1;
            return @intCast(@as(u32, @intCast(before -| 1)) | 0x40000000 | (t.trial_warn & 0x20000000));
        }
        at += take;
    }
    if (t.trial_warn & 0x40000000 != 0) return -5;
    return @intCast(len | (t.trial_warn & 0x20000000));
}

fn topWrap(screen: *Screen) bool {
    const pin = screen.pages.getTopLeft(.screen);
    return pin.rowAndCell().row.wrap_continuation;
}
fn mouseFlags(t: *TermModel) u32 {
    const event: u32 = switch (t.flags.mouse_event) {
        .x10 => 1,
        .normal => 2,
        .button => 3,
        .any => 4,
        else => 0,
    };
    const format: u32 = switch (t.flags.mouse_format) {
        .sgr => 1,
        .sgr_pixels => 2,
        .utf8 => 3,
        .urxvt => 4,
        else => 0,
    };
    const focus: u32 = @intFromBool(t.modes.get(.focus_event));
    return event | (format << 8) | (focus << 16);
}

export fn read_state(handle: Handle, data: *[21]u32) callconv(.c) c_int {
    const t = vt_api.zigTerminal(handle) orelse return -1;
    if (!bound(t, true)) return -1;
    const current = t.screens.active;
    const cur = &current.cursor;
    const p = t.screens.get(.primary) orelse return -1;
    const saved = p.saved_cursor;
    data.* = .{
        cur.x,                                       cur.y,                                   @intCast(current.pages.total_rows - t.rows), t.cols,                                          t.rows,                                 @intFromBool(cur.pending_wrap),               @intFromBool(t.screens.active_key == .alternate),
        @intFromBool(t.modes.get(.bracketed_paste)), @intFromBool(t.modes.get(.cursor_keys)), @intFromBool(t.modes.get(.cursor_visible)),  @intFromBool(t.modes.get(.synchronized_output)), current.kitty_keyboard.current().int(), mouseFlags(t),                                t.trial_keys,
        @intCast(p.pages.total_rows - t.rows),       @intFromBool(topWrap(current)),          t.trial_warn >> 31,                          t.trial_y,                                       if (saved) |s| s.x else 0,              if (saved) |s| @intFromBool(s.origin) else 0, @intFromBool(topWrap(p)),
    };
    return 0;
}

export fn preview_term(handle: Handle, data: [*]u32, capacity: usize) callconv(.c) c_int {
    const t = vt_api.zigTerminal(handle) orelse return -1;
    const n = @as(usize, t.cols) * t.rows * 2 + t.rows;
    if (n > capacity) return -2;
    const pages = &t.screens.active.pages;
    var pin = pages.getTopLeft(.active);
    var index: usize = t.rows;
    for (0..t.rows) |y| {
        const row = pin.rowAndCell().row;
        const pg = pin.node.page();
        data[y] = @as(u32, @intFromBool(row.wrap)) + 2 * @as(u32, @intFromBool(row.wrap_continuation));
        const cells = pg.getCells(row);
        for (cells[0..t.cols]) |cell| {
            if (cell.content_tag == .codepoint_grapheme or cell.wide != .narrow) return -3;
            var flags: u32 = 1;
            if (cell.content_tag != .codepoint) flags |= 64 else if (cell.hasStyling()) {
                const style = pg.styles.get(pg.memory, cell.style_id);
                if (style.flags.bold) flags |= 4;
                if (style.flags.faint) flags |= 8;
                if (style.flags.inverse) flags |= 16;
                if (style.flags.underline != .none) flags |= 128;
                if (style.flags.overline) flags |= 65536;
                if (style.flags.strikethrough) flags |= 131072;
                if (style.fg_color.value() != .none) flags |= 32;
                if (style.bg_color.value() != .none) flags |= 64;
            }
            if (cell.hasText()) flags |= 256;
            data[index] = flags;
            data[index + 1] = cell.codepoint();
            index += 2;
        }
        if (y + 1 < t.rows) pin = pin.down(1) orelse return -4;
    }
    return @intCast(index);
}

const Out = @import("std").Io.Writer;
const vt = @import("terminal/formatter.zig");
const TermModel = @import("terminal/Terminal.zig");
const Stops = @import("terminal/Tabstops.zig");
fn spillStops(w: *Out, stops: Stops, cols: usize) Out.Error!void {
    try w.writeAll("\x1b[3g");
    try w.writeAll("\r");
    var last_stop: usize = 0;
    for (0..cols) |i| {
        if (!stops.get(i)) continue;
        const delta = i - last_stop;
        if (delta == 8) try w.writeAll("\x1b[8C") else if (delta > 0) try w.print("\x1b[{d}C", .{delta});
        try w.writeAll("\x1bH");
        last_stop = i;
    }

    try w.writeAll("\x1b[H");
}
// The stock serializer can omit tabs on an empty screen and carries the first scroll's erase color.
fn stockRepaint(t: *TermModel) bool {
    const main = t.screens.get(.primary) orelse return true;
    if (t.parked_tabs) |stops| {
        for (0..t.cols) |x| if (stops.get(x) != (x % 8 == 0)) return true;
    }
    if (main.pages.total_rows == t.rows) {
        if (t.screens.active_key != .primary or main.cursor.x != 0 or main.cursor.y != 0 or main.cursor.pending_wrap) return false;
        for (0..t.cols) |x| if (t.tabstops.get(x) != (x % 8 == 0)) return true;
        return false;
    }
    const pin = main.pages.getTopLeft(.screen).down(t.rows - 1) orelse return true;
    var held = pin.node.pagePreservingState(main.pages.pool.alloc) catch return true;
    defer held.deinit();
    const pg = held.page();
    const cell = &pg.getCells(&pg.rows.ptr(pg.memory)[pin.y])[t.cols - 1];
    if (cell.content_tag != .codepoint) return true;
    if (!cell.hasStyling()) return false;
    return pg.styles.get(pg.memory, cell.style_id).bg_color.value() != .none;
}
fn spill(w: *Out, t: *TermModel, part: u32) !void {
    const opts: vt.Options = .{ .emit = .vt, .trim = false, .unwrap = true };
    if (part == 4) {
        if (stockRepaint(t)) try w.writeByte(1);
        return;
    }
    if (part == 1) {
        const prim = t.screens.get(.primary) orelse return error.Screen;
        if (t.parked_tabs) |stops| try spillStops(w, stops, t.cols);
        var prefix: vt.ScreenFormatter = .init(prim, opts);
        prefix.extra = .all;
        try prefix.format(w);
        if (prim.saved_cursor) |saved| {
            if (!saved.style.default()) try w.writeAll("\x1b7");
        }
        return;
    }
    var f: vt.TerminalFormatter = .init(t, opts);
    f.extra = .all;
    f.extra.palette = false;
    f.extra.pwd = false;
    f.extra.keyboard = false;
    f.extra.tabstops = true;
    if (part == 2) f.content = .none;
    if (t.screens.active.saved_cursor != null) f.extra.screen = .none;
    try f.format(w);
    if (!t.modes.get(.wraparound)) try w.writeAll("\x1b[?7l");
    try restoreRegister(w, t, opts, part);
}
export fn slice_term(handle: Handle, part: u32, out: [*]u8, n: usize) callconv(.c) c_int {
    const t = vt_api.zigTerminal(handle) orelse return -1;
    var w: Out = .fixed(out[0..n]);
    spill(&w, t, part) catch |e| return if (e == error.WriteFailed) -2 else -3;
    return @intCast(w.end);
}
fn restoreRegister(w: *Out, t: *TermModel, opts: vt.Options, part: u32) !void {
    const active = t.screens.active;
    const history = active.saved_cursor orelse return;
    const screen = t.screens.active_key == .alternate;
    const bit: u32 = if (screen) 262144 else 131072;
    const saved = t.trial_keys & bit == 0;
    const wrap = t.modes.get(.wraparound);
    const x = @min(history.x, t.cols - 1);
    const y = if (!screen and t.trial_mode & 4 != 0) @min(t.trial_y -| (active.pages.total_rows - t.rows), t.rows - 1) else @min(history.y, t.rows - 1);
    const region = t.scrolling_region;
    const origin = t.modes.get(.origin);
    try w.writeAll("\x1b]8;;\x1b\\\x1b[0m\x1b[r");
    try w.writeAll(if (saved) "\x1b[?7h" else "\x1b[?7l");
    try w.writeAll(if (history.origin) "\x1b[?6h" else "\x1b[?6l");
    try w.print("\x1b[{d};{d}H{f}\x1b7\x1b[0m", .{ y + 1, x + 1, history.style.formatterVt() });
    try w.writeAll(if (wrap) "\x1b[?7h" else "\x1b[?7l");
    try w.writeAll(if (origin) "\x1b[?6h" else "\x1b[?6l");
    if (region.top != 0 or region.bottom != t.rows - 1) try w.print("\x1b[{d};{d}r", .{ region.top + 1, region.bottom + 1 });
    var live: vt.ScreenFormatter = .init(active, opts);
    live.content = .none;
    live.extra = .all;
    if (part == 2 and active.cursor.pending_wrap) live.extra.cursor = false;
    if (origin) live.cursor_origin = .{ .x = region.left, .y = region.top };
    if (active.cursor.x <= region.right) live.wrap_column = region.right;
    try live.format(w);
}
