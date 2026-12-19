//! Main-display capture via CoreGraphics and input via posted CGEvents.
//! Needs Screen Recording and Accessibility permission for the app that launches us.

use super::keysym as ks;
use super::{Desktop, Frame, InputEvent};
use core_graphics::display::CGDisplay;
use core_graphics::event::{
    CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGKeyCode, CGMouseButton,
    ScrollEventUnit,
};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::CGPoint;
use std::collections::HashSet;

struct MacDesktop {
    display: CGDisplay,
    source: CGEventSource,
    buttons: u8,
    held: HashSet<u32>,
    scale: f64,
}

pub fn open() -> Result<Box<dyn Desktop>, String> {
    let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|_| "cannot create an input event source".to_string())?;
    Ok(Box::new(MacDesktop {
        display: CGDisplay::main(),
        source,
        buttons: 0,
        held: HashSet::new(),
        scale: 1.0,
    }))
}

impl Desktop for MacDesktop {
    fn capture(&mut self) -> Result<Frame, String> {
        let image = self.display.image().ok_or(
            "screen capture was denied; allow Topo under Privacy & Security > Screen Recording",
        )?;
        let (width, height, stride) = (image.width(), image.height(), image.bytes_per_row());
        let data = image.data();
        let bytes = data.bytes();
        let mut bgrx = Vec::with_capacity(width * height * 4);
        for row in 0..height {
            bgrx.extend_from_slice(&bytes[row * stride..row * stride + width * 4]);
        }
        let points = self.display.bounds().size.width;
        if points > 0.0 {
            self.scale = width as f64 / points;
        }
        Ok(Frame {
            width: width as u32,
            height: height as u32,
            bgrx,
        })
    }

    fn input(&mut self, event: InputEvent) {
        match event {
            InputEvent::Pointer { x, y, buttons } => self.pointer(x, y, buttons),
            InputEvent::Key { keysym, down } => self.key(keysym, down),
        }
    }
}

impl MacDesktop {
    fn pointer(&mut self, x: u16, y: u16, buttons: u8) {
        let origin = self.display.bounds().origin;
        let point = CGPoint::new(
            origin.x + x as f64 / self.scale,
            origin.y + y as f64 / self.scale,
        );
        let changed = self.buttons ^ buttons;
        let drag = match buttons & 0b111 {
            b if b & 1 != 0 => Some((CGEventType::LeftMouseDragged, CGMouseButton::Left)),
            b if b & 4 != 0 => Some((CGEventType::RightMouseDragged, CGMouseButton::Right)),
            b if b & 2 != 0 => Some((CGEventType::OtherMouseDragged, CGMouseButton::Center)),
            _ => None,
        };
        let (kind, button) = drag.unwrap_or((CGEventType::MouseMoved, CGMouseButton::Left));
        self.post_mouse(kind, point, button);
        for (bit, down, up, button) in [
            (
                0,
                CGEventType::LeftMouseDown,
                CGEventType::LeftMouseUp,
                CGMouseButton::Left,
            ),
            (
                1,
                CGEventType::OtherMouseDown,
                CGEventType::OtherMouseUp,
                CGMouseButton::Center,
            ),
            (
                2,
                CGEventType::RightMouseDown,
                CGEventType::RightMouseUp,
                CGMouseButton::Right,
            ),
        ] {
            if changed & (1 << bit) != 0 {
                let kind = if buttons & (1 << bit) != 0 { down } else { up };
                self.post_mouse(kind, point, button);
            }
        }
        let pressed_now = buttons & !self.buttons;
        for (bit, dy, dx) in [(3, 1, 0), (4, -1, 0), (5, 0, 1), (6, 0, -1)] {
            if pressed_now & (1 << bit) != 0 {
                if let Ok(event) = CGEvent::new_scroll_event(
                    self.source.clone(),
                    ScrollEventUnit::LINE,
                    2,
                    dy,
                    dx,
                    0,
                ) {
                    event.post(CGEventTapLocation::HID);
                }
            }
        }
        self.buttons = buttons;
    }

    fn post_mouse(&self, kind: CGEventType, point: CGPoint, button: CGMouseButton) {
        if let Ok(event) = CGEvent::new_mouse_event(self.source.clone(), kind, point, button) {
            event.post(CGEventTapLocation::HID);
        }
    }

    fn key(&mut self, keysym: u32, down: bool) {
        if down {
            self.held.insert(keysym);
        } else {
            self.held.remove(&keysym);
        }
        let shortcut = [
            ks::CONTROL_L,
            ks::CONTROL_R,
            ks::SUPER_L,
            ks::SUPER_R,
            ks::META_L,
            ks::META_R,
        ]
        .iter()
        .any(|k| self.held.contains(k));
        let keycode = special_keycode(keysym).or_else(|| {
            ks::to_char(keysym)
                .filter(|_| shortcut)
                .and_then(|ch| ansi_keycode(ch.to_ascii_lowercase()))
        });
        let Ok(event) =
            CGEvent::new_keyboard_event(self.source.clone(), keycode.unwrap_or(0), down)
        else {
            return;
        };
        if keycode.is_none() {
            // Plain typing: deliver the character itself so any keyboard layout works.
            let Some(ch) = ks::to_char(keysym) else {
                return;
            };
            event.set_string(&ch.to_string());
        }
        event.set_flags(self.modifier_flags());
        event.post(CGEventTapLocation::HID);
    }

    fn modifier_flags(&self) -> CGEventFlags {
        let mut flags = CGEventFlags::CGEventFlagNull;
        let held = |keys: &[u32]| keys.iter().any(|k| self.held.contains(k));
        if held(&[ks::SHIFT_L, ks::SHIFT_R]) {
            flags |= CGEventFlags::CGEventFlagShift;
        }
        if held(&[ks::CONTROL_L, ks::CONTROL_R]) {
            flags |= CGEventFlags::CGEventFlagControl;
        }
        if held(&[ks::ALT_L, ks::ALT_R]) {
            flags |= CGEventFlags::CGEventFlagAlternate;
        }
        if held(&[ks::SUPER_L, ks::SUPER_R, ks::META_L, ks::META_R]) {
            flags |= CGEventFlags::CGEventFlagCommand;
        }
        flags
    }
}

fn special_keycode(keysym: u32) -> Option<CGKeyCode> {
    Some(match keysym {
        ks::RETURN | ks::KP_ENTER => 36,
        ks::TAB => 48,
        0x20 => 49,
        ks::BACKSPACE => 51,
        ks::ESCAPE => 53,
        ks::SUPER_L | ks::SUPER_R | ks::META_L | ks::META_R => 55,
        ks::SHIFT_L => 56,
        ks::CAPS_LOCK => 57,
        ks::ALT_L => 58,
        ks::CONTROL_L => 59,
        ks::SHIFT_R => 60,
        ks::ALT_R => 61,
        ks::CONTROL_R => 62,
        ks::HOME => 115,
        ks::PAGE_UP => 116,
        ks::DELETE => 117,
        ks::END => 119,
        ks::PAGE_DOWN => 121,
        ks::LEFT => 123,
        ks::RIGHT => 124,
        ks::DOWN => 125,
        ks::UP => 126,
        k if (ks::F1..ks::F1 + 12).contains(&k) => {
            [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111][(k - ks::F1) as usize]
        }
        _ => return None,
    })
}

/// US-ANSI virtual keycodes, used only for shortcuts where the physical key matters.
fn ansi_keycode(ch: char) -> Option<CGKeyCode> {
    const KEYS: &str = "asdfhgzxcv\0bqweryt123465=97-80]ou[ip\0lj'k;\\,/nm.\0\0`";
    KEYS.chars()
        .position(|k| k == ch && k != '\0')
        .map(|index| index as CGKeyCode)
}
