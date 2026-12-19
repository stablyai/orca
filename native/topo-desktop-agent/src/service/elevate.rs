//! Re-runs this binary through the UAC prompt, so Topo never has to spawn a shell to elevate.

use super::win32_handle::OwnedHandle;
use windows::core::{w, HSTRING};
use windows::Win32::Foundation::ERROR_CANCELLED;
use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE};
use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

pub fn run_elevated(command: &str) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let file = HSTRING::from(exe.as_os_str());
    let parameters = HSTRING::from(command);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: w!("runas"),
        lpFile: windows::core::PCWSTR(file.as_ptr()),
        lpParameters: windows::core::PCWSTR(parameters.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    // SAFETY: `info` and the strings it points to outlive the call.
    if let Err(error) = unsafe { ShellExecuteExW(&mut info) } {
        if error.code() == ERROR_CANCELLED.to_hresult() {
            return Err("cancelled".into());
        }
        return Err(format!("could not request administrator rights: {error}"));
    }
    let process = OwnedHandle(info.hProcess);
    let mut code = 1u32;
    // SAFETY: `process` is the live elevated child we just started.
    unsafe {
        WaitForSingleObject(process.0, INFINITE);
        GetExitCodeProcess(process.0, &mut code).map_err(|e| e.to_string())?;
    }
    if code == 0 {
        Ok(())
    } else {
        Err(format!("{command} failed (exit code {code})"))
    }
}
