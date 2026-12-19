//! Ctrl+Alt+Del: the SYSTEM agent signals an inherited event and the service, the only caller Winlogon trusts, runs SendSAS.

use crate::desktop::SasTrigger;
use windows::core::{s, w};
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows::Win32::System::Threading::SetEvent;

pub fn trigger_from_inherited_event(raw: usize) -> SasTrigger {
    let event = raw;
    Box::new(move || {
        // SAFETY: the service passed us an inheritable event handle of this value.
        let _ = unsafe { SetEvent(HANDLE(event as *mut _)) };
    })
}

/// Raises the Secure Attention Sequence; needs the SoftwareSASGeneration policy the installer sets.
pub fn send_sas() {
    // SAFETY: sas.dll exports `VOID SendSAS(BOOL AsUser)`; we call it with the documented signature.
    unsafe {
        let Ok(module) = LoadLibraryW(w!("sas.dll")) else {
            return;
        };
        if let Some(proc) = GetProcAddress(module, s!("SendSAS")) {
            let send: unsafe extern "system" fn(i32) = std::mem::transmute(proc);
            send(0);
        }
    }
}
