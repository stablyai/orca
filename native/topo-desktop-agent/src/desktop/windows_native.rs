use super::windows_capture::{virtual_screen, GdiCapture};
use super::windows_desktop_switch::InputDesktopFollower;
use super::windows_input::WindowsInput;
use super::{Desktop, Frame, InputEvent, SasTrigger};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};

struct WindowsDesktop {
    follower: InputDesktopFollower,
    capture: GdiCapture,
    input: WindowsInput,
}

pub fn open(sas: Option<SasTrigger>) -> Result<Box<dyn Desktop>, String> {
    // SAFETY: process-wide setting; without it scaled monitors capture at logical size. Fails harmlessly if already set.
    let _ = unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    let mut desktop = WindowsDesktop {
        follower: InputDesktopFollower::new(),
        capture: GdiCapture::new(),
        input: WindowsInput::new(sas),
    };
    desktop.follow();
    Ok(Box::new(desktop))
}

impl WindowsDesktop {
    fn follow(&mut self) {
        if self.follower.follow() {
            self.capture.reset();
        }
    }
}

impl Desktop for WindowsDesktop {
    fn capture(&mut self) -> Result<Frame, String> {
        self.follow();
        self.capture.capture()
    }

    fn input(&mut self, event: InputEvent) {
        self.follow();
        match event {
            InputEvent::Pointer { x, y, buttons } => {
                self.input.pointer(virtual_screen(), x, y, buttons)
            }
            InputEvent::Key { keysym, down } => self.input.key(keysym, down),
        }
    }
}
