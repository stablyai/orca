//! X11 capture (GetImage + XFixes cursor) and XTEST input. Wayland sessions are refused up front.

use super::{Desktop, Frame, InputEvent};
use std::collections::HashMap;
use x11rb::connection::Connection;
use x11rb::protocol::xfixes::ConnectionExt as _;
use x11rb::protocol::xproto::{ConnectionExt as _, ImageFormat, Window};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;

const KEY_PRESS: u8 = 2;
const KEY_RELEASE: u8 = 3;
const BUTTON_PRESS: u8 = 4;
const BUTTON_RELEASE: u8 = 5;
const MOTION_NOTIFY: u8 = 6;

struct X11Desktop {
    conn: RustConnection,
    root: Window,
    keycodes: HashMap<u32, u8>,
    buttons: u8,
    cursor: bool,
}

pub fn open() -> Result<Box<dyn Desktop>, String> {
    if std::env::var("XDG_SESSION_TYPE").is_ok_and(|kind| kind == "wayland") {
        return Err("Wayland sessions are not supported yet; log in with an X11 session to share this screen.".into());
    }
    let (conn, screen) =
        x11rb::connect(None).map_err(|e| format!("cannot open the X display: {e}"))?;
    let root = conn.setup().roots[screen].root;
    conn.xtest_get_version(2, 2)
        .map_err(|e| e.to_string())?
        .reply()
        .map_err(|_| "the X server lacks the XTEST extension".to_string())?;
    let cursor = conn
        .xfixes_query_version(4, 0)
        .ok()
        .and_then(|cookie| cookie.reply().ok())
        .is_some();
    let keycodes = keycode_map(&conn)?;
    Ok(Box::new(X11Desktop {
        conn,
        root,
        keycodes,
        buttons: 0,
        cursor,
    }))
}

fn keycode_map(conn: &RustConnection) -> Result<HashMap<u32, u8>, String> {
    let setup = conn.setup();
    let (min, max) = (setup.min_keycode, setup.max_keycode);
    let mapping = conn
        .get_keyboard_mapping(min, max - min + 1)
        .map_err(|e| e.to_string())?
        .reply()
        .map_err(|e| e.to_string())?;
    let per = mapping.keysyms_per_keycode as usize;
    let mut map = HashMap::new();
    for (index, keysyms) in mapping.keysyms.chunks(per.max(1)).enumerate() {
        for &keysym in keysyms.iter().filter(|k| **k != 0) {
            map.entry(keysym).or_insert(min + index as u8);
        }
    }
    Ok(map)
}

impl Desktop for X11Desktop {
    fn capture(&mut self) -> Result<Frame, String> {
        let geometry = self
            .conn
            .get_geometry(self.root)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?;
        let (width, height) = (geometry.width, geometry.height);
        let image = self
            .conn
            .get_image(ImageFormat::Z_PIXMAP, self.root, 0, 0, width, height, !0)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| e.to_string())?;
        if image.data.len() < width as usize * height as usize * 4 {
            return Err("only 24/32-bit X displays are supported".into());
        }
        let mut frame = Frame {
            width: width as u32,
            height: height as u32,
            bgrx: image.data,
        };
        if self.cursor {
            self.draw_cursor(&mut frame);
        }
        Ok(frame)
    }

    fn input(&mut self, event: InputEvent) {
        match event {
            InputEvent::Pointer { x, y, buttons } => {
                let _ = self.conn.xtest_fake_input(
                    MOTION_NOTIFY,
                    0,
                    0,
                    self.root,
                    x as i16,
                    y as i16,
                    0,
                );
                let changed = self.buttons ^ buttons;
                for bit in 0..7u8 {
                    if changed & (1 << bit) != 0 {
                        let kind = if buttons & (1 << bit) != 0 {
                            BUTTON_PRESS
                        } else {
                            BUTTON_RELEASE
                        };
                        // RFB button bits map one-to-one onto X buttons 1..7.
                        let _ = self
                            .conn
                            .xtest_fake_input(kind, bit + 1, 0, self.root, 0, 0, 0);
                    }
                }
                self.buttons = buttons;
            }
            InputEvent::Key { keysym, down } => {
                if let Some(&keycode) = self.keycodes.get(&keysym) {
                    let kind = if down { KEY_PRESS } else { KEY_RELEASE };
                    let _ = self
                        .conn
                        .xtest_fake_input(kind, keycode, 0, self.root, 0, 0, 0);
                }
            }
        }
        let _ = self.conn.flush();
    }
}

impl X11Desktop {
    fn draw_cursor(&self, frame: &mut Frame) {
        let Some(cursor) = self
            .conn
            .xfixes_get_cursor_image()
            .ok()
            .and_then(|cookie| cookie.reply().ok())
        else {
            return;
        };
        let left = cursor.x as i32 - cursor.xhot as i32;
        let top = cursor.y as i32 - cursor.yhot as i32;
        for row in 0..cursor.height as i32 {
            for col in 0..cursor.width as i32 {
                let (x, y) = (left + col, top + row);
                if x < 0 || y < 0 || x >= frame.width as i32 || y >= frame.height as i32 {
                    continue;
                }
                let argb = cursor.cursor_image[(row * cursor.width as i32 + col) as usize];
                let alpha = argb >> 24;
                if alpha == 0 {
                    continue;
                }
                let offset = (y as usize * frame.width as usize + x as usize) * 4;
                // Premultiplied ARGB over the screen pixel.
                for (channel, shift) in [(0, 0), (1, 8), (2, 16)] {
                    let src = (argb >> shift) & 0xff;
                    let dst = frame.bgrx[offset + channel] as u32;
                    frame.bgrx[offset + channel] = (src + dst * (255 - alpha) / 255).min(255) as u8;
                }
            }
        }
    }
}
