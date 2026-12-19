//! Optional LocalSystem service: launches the agent as SYSTEM in the console session so it reaches the lock screen and UAC prompts.

pub mod client;
pub mod elevate;
pub mod host;
pub mod install;
pub mod sas;
mod session_launch;
mod win32_handle;

pub const SERVICE_NAME: &str = "TopoDesktopAgent";
pub const SERVICE_DISPLAY_NAME: &str = "Topo Desktop Agent";
pub const PIPE_NAME: &str = r"\\.\pipe\topo-desktop-agent";
