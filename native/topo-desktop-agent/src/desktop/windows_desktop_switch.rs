use windows::Win32::Foundation::{GENERIC_ALL, HANDLE};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, SetThreadDesktop,
    DESKTOP_ACCESS_FLAGS, DESKTOP_CONTROL_FLAGS, HDESK, UOI_NAME,
};

/// Keeps the calling thread on whichever desktop takes input: Default, Winlogon (lock screen) or the UAC secure desktop.
pub struct InputDesktopFollower {
    current: Option<HDESK>,
    name: String,
    last_error: String,
}

impl InputDesktopFollower {
    pub fn new() -> Self {
        Self {
            current: None,
            name: String::new(),
            last_error: String::new(),
        }
    }

    // Capture polls this every frame, so only log when the failure changes.
    fn report(&mut self, error: String) {
        if error != self.last_error {
            eprintln!("cannot follow input desktop: {error}");
            self.last_error = error;
        }
    }

    /// True when the thread moved; only SYSTEM can open Winlogon, so user mode stays put there.
    pub fn follow(&mut self) -> bool {
        // SAFETY: plain Win32 call; the returned handle is closed or kept in `current`.
        let desktop = match unsafe {
            OpenInputDesktop(
                DESKTOP_CONTROL_FLAGS(0),
                false,
                DESKTOP_ACCESS_FLAGS(GENERIC_ALL.0),
            )
        } {
            Ok(desktop) => desktop,
            Err(error) => {
                self.report(format!("OpenInputDesktop: {error}"));
                return false;
            }
        };
        let name = desktop_name(desktop);
        if name == self.name {
            // SAFETY: we own `desktop` and it is not the thread's desktop.
            let _ = unsafe { CloseDesktop(desktop) };
            return false;
        }
        // SAFETY: `desktop` is a live handle we own.
        if let Err(error) = unsafe { SetThreadDesktop(desktop) } {
            self.report(format!("SetThreadDesktop({name}): {error}"));
            // SAFETY: we own `desktop` and it is not the thread's desktop.
            let _ = unsafe { CloseDesktop(desktop) };
            return false;
        }
        eprintln!("input desktop: {name}");
        self.last_error.clear();
        if let Some(previous) = self.current.replace(desktop) {
            // SAFETY: the thread left `previous`, which we opened.
            let _ = unsafe { CloseDesktop(previous) };
        }
        self.name = name;
        true
    }
}

fn desktop_name(desktop: HDESK) -> String {
    let mut buffer = [0u16; 256];
    let mut needed = 0u32;
    // SAFETY: buffer and length describe the same writable memory.
    let ok = unsafe {
        GetUserObjectInformationW(
            HANDLE(desktop.0),
            UOI_NAME,
            Some(buffer.as_mut_ptr().cast()),
            (buffer.len() * 2) as u32,
            Some(&mut needed),
        )
    };
    if ok.is_err() {
        return String::new();
    }
    let len = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
    String::from_utf16_lossy(&buffer[..len])
}
