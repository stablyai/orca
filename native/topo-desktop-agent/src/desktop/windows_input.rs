use super::keysym as ks;
use super::windows_capture::VirtualScreen;
use std::collections::HashMap;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    MapVirtualKeyW, SendInput, VkKeyScanW, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
    KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC,
    MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEINPUT, MOUSE_EVENT_FLAGS,
    VIRTUAL_KEY,
};

const WHEEL_DELTA: i32 = 120;

/// How a pressed keysym was delivered, so its release goes out the same way.
#[derive(Clone, Copy)]
enum Pressed {
    VirtualKey(u16, bool),
    Unicode(u16),
}

pub struct WindowsInput {
    buttons: u8,
    pressed: HashMap<u32, Pressed>,
    sas: Option<super::SasTrigger>,
}

impl WindowsInput {
    pub fn new(sas: Option<super::SasTrigger>) -> Self {
        Self {
            buttons: 0,
            pressed: HashMap::new(),
            sas,
        }
    }

    pub fn pointer(&mut self, screen: VirtualScreen, x: u16, y: u16, buttons: u8) {
        let mut inputs = vec![mouse(
            normalize(x as i32, screen.width),
            normalize(y as i32, screen.height),
            0,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        )];
        let changed = self.buttons ^ buttons;
        for (bit, down, up) in [
            (0, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
            (1, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
            (2, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        ] {
            if changed & (1 << bit) != 0 {
                let flags = if buttons & (1 << bit) != 0 { down } else { up };
                inputs.push(mouse(0, 0, 0, flags));
            }
        }
        // Wheel bits are momentary: each press is one notch.
        let pressed_now = buttons & !self.buttons;
        for (bit, delta, flags) in [
            (3, WHEEL_DELTA, MOUSEEVENTF_WHEEL),
            (4, -WHEEL_DELTA, MOUSEEVENTF_WHEEL),
            (5, -WHEEL_DELTA, MOUSEEVENTF_HWHEEL),
            (6, WHEEL_DELTA, MOUSEEVENTF_HWHEEL),
        ] {
            if pressed_now & (1 << bit) != 0 {
                inputs.push(mouse(0, 0, delta, flags));
            }
        }
        self.buttons = buttons;
        send(&inputs);
    }

    pub fn key(&mut self, keysym: u32, down: bool) {
        if down && keysym == ks::DELETE && self.ctrl_alt_held() {
            if let Some(sas) = &self.sas {
                // SendInput cannot synthesize Ctrl+Alt+Del; Winlogon only honors SendSAS.
                sas();
                return;
            }
        }
        if !down {
            match self.pressed.remove(&keysym) {
                Some(Pressed::VirtualKey(vk, extended)) => send(&[key_input(vk, extended, false)]),
                Some(Pressed::Unicode(unit)) => send(&[unicode_input(unit, false)]),
                None => {}
            }
            return;
        }
        if let Some((vk, extended)) = special_virtual_key(keysym) {
            self.pressed
                .insert(keysym, Pressed::VirtualKey(vk, extended));
            send(&[key_input(vk, extended, true)]);
            return;
        }
        let Some(ch) = ks::to_char(keysym) else {
            return;
        };
        // Shortcuts like Ctrl+C need the real key; plain typing uses Unicode so any layout works.
        if self.shortcut_modifier_held() {
            if let Some(vk) = layout_virtual_key(ch) {
                self.pressed.insert(keysym, Pressed::VirtualKey(vk, false));
                send(&[key_input(vk, false, true)]);
                return;
            }
        }
        let mut units = [0u16; 2];
        let encoded = ch.encode_utf16(&mut units);
        if let [unit] = encoded {
            self.pressed.insert(keysym, Pressed::Unicode(*unit));
            send(&[unicode_input(*unit, true)]);
        } else {
            // Surrogate pairs cannot be held; type them whole.
            let inputs: Vec<INPUT> = encoded
                .iter()
                .flat_map(|unit| [unicode_input(*unit, true), unicode_input(*unit, false)])
                .collect();
            send(&inputs);
        }
    }

    fn held(&self, keysyms: &[u32]) -> bool {
        keysyms
            .iter()
            .any(|keysym| self.pressed.contains_key(keysym))
    }

    fn ctrl_alt_held(&self) -> bool {
        self.held(&[ks::CONTROL_L, ks::CONTROL_R]) && self.held(&[ks::ALT_L, ks::ALT_R])
    }

    fn shortcut_modifier_held(&self) -> bool {
        // AltGr arrives as Ctrl+Alt on Windows layouts; treat it as typing, not a shortcut.
        if self.held(&[ks::ISO_LEVEL3_SHIFT]) {
            return false;
        }
        self.held(&[
            ks::CONTROL_L,
            ks::CONTROL_R,
            ks::ALT_L,
            ks::ALT_R,
            ks::SUPER_L,
            ks::SUPER_R,
            ks::META_L,
            ks::META_R,
        ])
    }
}

fn normalize(value: i32, extent: i32) -> i32 {
    if extent <= 1 {
        return 0;
    }
    (value.clamp(0, extent - 1) * 65535) / (extent - 1)
}

fn mouse(dx: i32, dy: i32, data: i32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: data as u32,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn key_input(vk: u16, extended: bool, down: bool) -> INPUT {
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if extended {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if !down {
        flags |= KEYEVENTF_KEYUP;
    }
    // SAFETY: MapVirtualKeyW has no preconditions.
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn unicode_input(unit: u16, down: bool) -> INPUT {
    let mut flags = KEYEVENTF_UNICODE;
    if !down {
        flags |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(0),
                wScan: unit,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send(inputs: &[INPUT]) {
    if inputs.is_empty() {
        return;
    }
    // SAFETY: `inputs` is a valid slice of fully initialized INPUT records.
    unsafe {
        SendInput(inputs, std::mem::size_of::<INPUT>() as i32);
    }
}

fn layout_virtual_key(ch: char) -> Option<u16> {
    let mut units = [0u16; 2];
    let [unit] = ch.to_ascii_lowercase().encode_utf16(&mut units) else {
        return None;
    };
    // SAFETY: VkKeyScanW has no preconditions.
    let result = unsafe { VkKeyScanW(*unit) };
    (result != -1).then_some((result as u16) & 0xff)
}

/// Keysym → (virtual key, extended-key flag) for non-character keys.
fn special_virtual_key(keysym: u32) -> Option<(u16, bool)> {
    let mapped = match keysym {
        ks::BACKSPACE => (0x08, false),
        ks::TAB => (0x09, false),
        ks::RETURN => (0x0d, false),
        ks::KP_ENTER => (0x0d, true),
        ks::PAUSE => (0x13, false),
        ks::CAPS_LOCK => (0x14, false),
        ks::ESCAPE => (0x1b, false),
        ks::PAGE_UP => (0x21, true),
        ks::PAGE_DOWN => (0x22, true),
        ks::END => (0x23, true),
        ks::HOME => (0x24, true),
        ks::LEFT => (0x25, true),
        ks::UP => (0x26, true),
        ks::RIGHT => (0x27, true),
        ks::DOWN => (0x28, true),
        ks::PRINT => (0x2c, true),
        ks::INSERT => (0x2d, true),
        ks::DELETE => (0x2e, true),
        ks::KP_DELETE => (0x6e, false),
        ks::SUPER_L | ks::META_L => (0x5b, true),
        ks::SUPER_R | ks::META_R => (0x5c, true),
        ks::MENU => (0x5d, true),
        ks::KP_0..=ks::KP_9 => (0x60 + (keysym - ks::KP_0) as u16, false),
        ks::KP_MULTIPLY => (0x6a, false),
        ks::KP_ADD => (0x6b, false),
        ks::KP_SUBTRACT => (0x6d, false),
        ks::KP_DECIMAL => (0x6e, false),
        ks::KP_DIVIDE => (0x6f, true),
        ks::F1..=ks::F24 => (0x70 + (keysym - ks::F1) as u16, false),
        ks::NUM_LOCK => (0x90, true),
        ks::SCROLL_LOCK => (0x91, false),
        ks::SHIFT_L => (0xa0, false),
        ks::SHIFT_R => (0xa1, false),
        ks::CONTROL_L => (0xa2, false),
        ks::CONTROL_R => (0xa3, true),
        ks::ALT_L => (0xa4, false),
        ks::ALT_R | ks::ISO_LEVEL3_SHIFT => (0xa5, true),
        _ => return None,
    };
    Some(mapped)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_to_absolute_range() {
        assert_eq!(normalize(0, 1920), 0);
        assert_eq!(normalize(1919, 1920), 65535);
        assert_eq!(normalize(5000, 1920), 65535);
    }

    #[test]
    fn maps_navigation_keys_as_extended() {
        assert_eq!(special_virtual_key(ks::LEFT), Some((0x25, true)));
        assert_eq!(special_virtual_key(ks::F1 + 11), Some((0x7b, false)));
        assert_eq!(special_virtual_key(0x61), None);
    }
}
