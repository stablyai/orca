use super::Frame;
use std::ffi::c_void;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
    SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HBITMAP, HDC,
    HGDIOBJ, SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DrawIconEx, GetCursorInfo, GetIconInfo, GetSystemMetrics, CURSORINFO, CURSOR_SHOWING,
    DI_NORMAL, ICONINFO, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
    SM_YVIRTUALSCREEN,
};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct VirtualScreen {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

pub fn virtual_screen() -> VirtualScreen {
    // SAFETY: GetSystemMetrics has no preconditions.
    unsafe {
        VirtualScreen {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN),
            y: GetSystemMetrics(SM_YVIRTUALSCREEN),
            width: GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1),
            height: GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1),
        }
    }
}

/// GDI capture: unlike DXGI duplication it also works on the Winlogon and UAC desktops.
pub struct GdiCapture {
    surface: Option<Surface>,
}

struct Surface {
    screen: VirtualScreen,
    dc: HDC,
    bitmap: HBITMAP,
    previous: HGDIOBJ,
    bits: *mut c_void,
}

impl Drop for Surface {
    fn drop(&mut self) {
        // SAFETY: these GDI objects were created together in `Surface::new` and are released once.
        unsafe {
            SelectObject(self.dc, self.previous);
            let _ = DeleteObject(self.bitmap.into());
            let _ = DeleteDC(self.dc);
        }
    }
}

impl Surface {
    fn new(screen: VirtualScreen, screen_dc: HDC) -> Result<Self, String> {
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: screen.width,
                biHeight: -screen.height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        // SAFETY: standard memory-DC + DIB section setup; failures release what was created.
        unsafe {
            let dc = CreateCompatibleDC(Some(screen_dc));
            if dc.is_invalid() {
                return Err("CreateCompatibleDC failed".into());
            }
            let mut bits = std::ptr::null_mut();
            let bitmap = match CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0)
            {
                Ok(bitmap) => bitmap,
                Err(error) => {
                    let _ = DeleteDC(dc);
                    return Err(format!("CreateDIBSection failed: {error}"));
                }
            };
            let previous = SelectObject(dc, bitmap.into());
            Ok(Self {
                screen,
                dc,
                bitmap,
                previous,
                bits,
            })
        }
    }
}

impl GdiCapture {
    pub fn new() -> Self {
        Self { surface: None }
    }

    /// Drop cached GDI objects; they belong to the desktop that was current when created.
    pub fn reset(&mut self) {
        self.surface = None;
    }

    pub fn capture(&mut self) -> Result<Frame, String> {
        let screen = virtual_screen();
        // SAFETY: the screen DC is released before returning on every path.
        let screen_dc = unsafe { GetDC(None) };
        if screen_dc.is_invalid() {
            return Err("GetDC failed".into());
        }
        let result = self.capture_into(screen, screen_dc);
        // SAFETY: matches the GetDC above.
        unsafe {
            ReleaseDC(None::<HWND>, screen_dc);
        }
        result
    }

    fn capture_into(&mut self, screen: VirtualScreen, screen_dc: HDC) -> Result<Frame, String> {
        if self.surface.as_ref().map(|s| s.screen) != Some(screen) {
            self.surface = None;
            self.surface = Some(Surface::new(screen, screen_dc)?);
        }
        let Some(surface) = self.surface.as_ref() else {
            return Err("no capture surface".into());
        };
        // SAFETY: both DCs are live; the blit stays within the DIB's dimensions.
        unsafe {
            BitBlt(
                surface.dc,
                0,
                0,
                screen.width,
                screen.height,
                Some(screen_dc),
                screen.x,
                screen.y,
                SRCCOPY | CAPTUREBLT,
            )
            .map_err(|error| format!("BitBlt failed: {error}"))?;
            draw_cursor(surface.dc, screen);
        }
        let len = screen.width as usize * screen.height as usize * 4;
        // SAFETY: the DIB section holds exactly width*height 32-bit pixels.
        let bgrx = unsafe { std::slice::from_raw_parts(surface.bits.cast::<u8>(), len) }.to_vec();
        Ok(Frame {
            width: screen.width as u32,
            height: screen.height as u32,
            bgrx,
        })
    }
}

/// GDI never includes the pointer, so paint it like the user would see it.
unsafe fn draw_cursor(dc: HDC, screen: VirtualScreen) {
    let mut info = CURSORINFO {
        cbSize: std::mem::size_of::<CURSORINFO>() as u32,
        ..Default::default()
    };
    if GetCursorInfo(&mut info).is_err()
        || info.flags != CURSOR_SHOWING
        || info.hCursor.is_invalid()
    {
        return;
    }
    let mut icon = ICONINFO::default();
    if GetIconInfo(info.hCursor.into(), &mut icon).is_err() {
        return;
    }
    let x = info.ptScreenPos.x - icon.xHotspot as i32 - screen.x;
    let y = info.ptScreenPos.y - icon.yHotspot as i32 - screen.y;
    let _ = DrawIconEx(dc, x, y, info.hCursor.into(), 0, 0, 0, None, DI_NORMAL);
    if !icon.hbmMask.is_invalid() {
        let _ = DeleteObject(icon.hbmMask.into());
    }
    if !icon.hbmColor.is_invalid() {
        let _ = DeleteObject(icon.hbmColor.into());
    }
}
