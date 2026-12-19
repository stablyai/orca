use windows::Win32::Foundation::{CloseHandle, HANDLE};

/// Closes the wrapped handle on drop.
pub struct OwnedHandle(pub HANDLE);

// SAFETY: kernel handles may be used and closed from any thread.
unsafe impl Send for OwnedHandle {}
// SAFETY: as above; we only ever pass the raw value to thread-safe Win32 calls.
unsafe impl Sync for OwnedHandle {}

impl OwnedHandle {
    /// Gives up ownership without closing, for handing to `File::from_raw_handle`.
    pub fn into_raw(self) -> *mut std::ffi::c_void {
        std::mem::ManuallyDrop::new(self).0 .0
    }
}

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() && !self.0 .0.is_null() {
            // SAFETY: we own this handle and close it exactly once.
            let _ = unsafe { CloseHandle(self.0) };
        }
    }
}
