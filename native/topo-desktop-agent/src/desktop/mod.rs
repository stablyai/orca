//! Screen capture and input injection behind one thread, since Windows binds both to the calling thread's desktop.

use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

// Windows maps every keysym; the other platforms only need some.
#[cfg_attr(not(windows), allow(dead_code))]
pub mod keysym;
#[cfg(target_os = "linux")]
mod linux_x11;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows_capture;
#[cfg(windows)]
mod windows_desktop_switch;
#[cfg(windows)]
mod windows_input;
#[cfg(windows)]
mod windows_native;

/// Top-down rows of B, G, R, X bytes; stride is `width * 4`.
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub bgrx: Vec<u8>,
}

#[derive(Clone, Copy, Debug)]
pub enum InputEvent {
    Pointer { x: u16, y: u16, buttons: u8 },
    Key { keysym: u32, down: bool },
}

pub trait Desktop {
    fn capture(&mut self) -> Result<Frame, String>;
    fn input(&mut self, event: InputEvent);
}

/// Signals a privileged helper to raise the Secure Attention Sequence (Ctrl+Alt+Del).
pub type SasTrigger = Box<dyn Fn() + Send>;

fn open_native(sas: Option<SasTrigger>) -> Result<Box<dyn Desktop>, String> {
    #[cfg(windows)]
    {
        windows_native::open(sas)
    }
    #[cfg(target_os = "linux")]
    {
        let _ = sas;
        linux_x11::open()
    }
    #[cfg(target_os = "macos")]
    {
        let _ = sas;
        macos::open()
    }
}

enum Command {
    Capture(Sender<Result<Arc<Frame>, String>>),
    Input(InputEvent),
}

// Several update requests inside one interval share a capture; it also caps the frame rate.
const MIN_CAPTURE_INTERVAL: Duration = Duration::from_millis(33);

#[derive(Clone)]
pub struct DesktopHandle {
    commands: Sender<Command>,
}

impl DesktopHandle {
    pub fn spawn(sas: Option<SasTrigger>) -> Result<Self, String> {
        let (commands, receiver) = channel();
        let (ready_tx, ready_rx) = channel();
        thread::Builder::new()
            .name("desktop".into())
            .spawn(move || match open_native(sas) {
                Ok(desktop) => {
                    let _ = ready_tx.send(Ok(()));
                    run(desktop, receiver);
                }
                Err(error) => {
                    let _ = ready_tx.send(Err(error));
                }
            })
            .map_err(|error| error.to_string())?;
        ready_rx
            .recv()
            .map_err(|_| "desktop thread exited".to_string())??;
        Ok(Self { commands })
    }

    pub fn capture(&self) -> Result<Arc<Frame>, String> {
        let (reply, result) = channel();
        self.commands
            .send(Command::Capture(reply))
            .map_err(|_| "desktop thread exited".to_string())?;
        result
            .recv()
            .map_err(|_| "desktop thread exited".to_string())?
    }

    pub fn input(&self, event: InputEvent) {
        let _ = self.commands.send(Command::Input(event));
    }
}

fn run(mut desktop: Box<dyn Desktop>, receiver: Receiver<Command>) {
    let mut cached: Option<(Instant, Arc<Frame>)> = None;
    while let Ok(command) = receiver.recv() {
        match command {
            Command::Input(event) => desktop.input(event),
            Command::Capture(reply) => {
                if let Some((at, frame)) = &cached {
                    if at.elapsed() < MIN_CAPTURE_INTERVAL {
                        let _ = reply.send(Ok(frame.clone()));
                        continue;
                    }
                }
                let result = desktop.capture().map(Arc::new);
                if let Ok(frame) = &result {
                    cached = Some((Instant::now(), frame.clone()));
                }
                let _ = reply.send(result);
            }
        }
    }
}
