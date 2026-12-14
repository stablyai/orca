use std::path::Path;
use std::time::{Duration, Instant};

pub(super) struct PowerShellStartup {
    deadline: Instant,
    state: Preamble,
}

#[derive(Clone, Copy)]
enum Preamble {
    Text,
    Escape,
    Csi,
    Osc(usize),
    Title,
}

impl PowerShellStartup {
    pub(super) fn new(file: &str, args: &[String]) -> Option<Self> {
        let name = Path::new(file).file_name()?.to_str()?;
        if !["powershell.exe", "pwsh.exe", "powershell", "pwsh"]
            .iter()
            .any(|shell| name.eq_ignore_ascii_case(shell))
        {
            return None;
        }

        // The logo is printed before PowerShell binds its break handler. Only guard
        // interactive -NoLogo shells, including Orca's -NoExit -EncodedCommand bootstrap.
        let mut no_logo = false;
        let mut no_exit = false;
        for arg in args {
            if arg.eq_ignore_ascii_case("-NoLogo") {
                no_logo = true;
            } else if arg.eq_ignore_ascii_case("-NoExit") {
                no_exit = true;
            } else if no_exit && arg.eq_ignore_ascii_case("-EncodedCommand") {
                break;
            } else if !arg.eq_ignore_ascii_case("-NoProfile") {
                return None;
            }
        }
        no_logo.then(|| Self {
            // A silent profile or paused output must not block the input queue indefinitely.
            deadline: Instant::now() + Duration::from_secs(5),
            state: Preamble::Text,
        })
    }

    pub(super) fn remaining(&self) -> Duration {
        self.deadline.saturating_duration_since(Instant::now())
    }

    pub(super) fn is_da1_reply(bytes: &[u8]) -> bool {
        matches!(bytes, b"\x1b[?61;4c" | b"\x1b[?1;2c")
    }

    // ConPTY emits mode switches, cursor controls and a localized window title
    // before the shell can handle Ctrl+C. OSC 133;C can precede even a silent command.
    pub(super) fn saw_shell_output(&mut self, bytes: &[u8]) -> bool {
        use Preamble::*;
        for &byte in bytes {
            self.state = match (self.state, byte) {
                (_, 0x1b) => Escape,
                (Escape, b'[') => Csi,
                (Escape, b']') => Osc(0),
                (Escape, _) | (Csi, 0x40..=0x7e) | (Osc(_) | Title, 7) => Text,
                (Csi, _) => Csi,
                (Osc(4), b'A' | b'C') => return true,
                (Osc(i), _) if b"133;".get(i) == Some(&byte) => Osc(i + 1),
                (Osc(_) | Title, _) => Title,
                (Text, 0..=31) => Text,
                (Text, _) => return true,
            };
        }
        false
    }
}
