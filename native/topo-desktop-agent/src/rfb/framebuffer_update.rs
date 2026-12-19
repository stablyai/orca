//! Builds FramebufferUpdate messages from changed screen regions.

use super::pixel_format::PixelFormat;
use crate::desktop::Frame;

pub const ENCODING_RAW: i32 = 0;
pub const ENCODING_TIGHT: i32 = 7;
pub const ENCODING_DESKTOP_SIZE: i32 = -223;
const QUALITY_LEVEL_0: i32 = -32;
const QUALITY_LEVEL_9: i32 = -23;

const TILE: u32 = 64;
/// Tight rectangles may not be wider than this.
const MAX_RECT_WIDTH: u32 = 2048;
// JPEG quality per Tight quality level, as TigerVNC maps them.
const JPEG_QUALITY: [u8; 10] = [15, 29, 41, 42, 62, 77, 79, 86, 92, 100];

#[derive(Clone, Copy, Debug, Default)]
pub struct ClientEncodings {
    pub tight: bool,
    pub desktop_size: bool,
    pub jpeg_quality: Option<u8>,
}

impl ClientEncodings {
    pub fn from_list(list: &[i32]) -> Self {
        let mut encodings = ClientEncodings::default();
        for &encoding in list {
            match encoding {
                ENCODING_TIGHT => encodings.tight = true,
                ENCODING_DESKTOP_SIZE => encodings.desktop_size = true,
                QUALITY_LEVEL_0..=QUALITY_LEVEL_9 if encodings.jpeg_quality.is_none() => {
                    encodings.jpeg_quality =
                        Some(JPEG_QUALITY[(encoding - QUALITY_LEVEL_0) as usize]);
                }
                _ => {}
            }
        }
        encodings
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// Tile-granular changed regions; adjacent changed tiles in a row merge into one rectangle.
pub fn changed_rects(previous: Option<&Frame>, current: &Frame) -> Vec<Rect> {
    let comparable = previous.filter(|p| p.width == current.width && p.height == current.height);
    let stride = current.width as usize * 4;
    let mut rects = Vec::new();
    let mut y = 0;
    while y < current.height {
        let height = TILE.min(current.height - y);
        let mut run: Option<Rect> = None;
        let mut x = 0;
        while x < current.width {
            let width = TILE.min(current.width - x);
            let dirty = comparable.is_none_or(|previous| {
                (y..y + height).any(|row| {
                    let start = row as usize * stride + x as usize * 4;
                    let end = start + width as usize * 4;
                    previous.bgrx[start..end] != current.bgrx[start..end]
                })
            });
            match (&mut run, dirty) {
                (Some(rect), true) if rect.width + width <= MAX_RECT_WIDTH => rect.width += width,
                (_, true) => {
                    rects.extend(run.take());
                    run = Some(Rect {
                        x,
                        y,
                        width,
                        height,
                    });
                }
                (_, false) => rects.extend(run.take()),
            }
            x += width;
        }
        rects.extend(run);
        y += height;
    }
    rects
}

pub struct UpdateWriter {
    format: PixelFormat,
    encodings: ClientEncodings,
    rects: u16,
    body: Vec<u8>,
}

impl UpdateWriter {
    pub fn new(format: PixelFormat, encodings: ClientEncodings) -> Self {
        Self {
            format,
            encodings,
            rects: 0,
            body: Vec::new(),
        }
    }

    pub fn desktop_size(&mut self, width: u32, height: u32) {
        self.header(
            Rect {
                x: 0,
                y: 0,
                width,
                height,
            },
            ENCODING_DESKTOP_SIZE,
        );
    }

    pub fn rect(&mut self, frame: &Frame, rect: Rect) -> Result<(), String> {
        if self.encodings.tight {
            if let Some((b, g, r)) = solid_colour(frame, rect) {
                self.header(rect, ENCODING_TIGHT);
                // Tight "fill" compression: one pixel paints the whole rectangle.
                self.body.push(0x80);
                self.format.write_tight_pixel(&mut self.body, r, g, b);
                return Ok(());
            }
            if let Some(quality) = self.encodings.jpeg_quality {
                let jpeg = encode_jpeg(frame, rect, quality)?;
                self.header(rect, ENCODING_TIGHT);
                self.body.push(0x90);
                write_compact_length(&mut self.body, jpeg.len());
                self.body.extend_from_slice(&jpeg);
                return Ok(());
            }
        }
        self.header(rect, ENCODING_RAW);
        let stride = frame.width as usize * 4;
        for row in rect.y..rect.y + rect.height {
            let start = row as usize * stride + rect.x as usize * 4;
            let pixels = &frame.bgrx[start..start + rect.width as usize * 4];
            if self.format == PixelFormat::NATIVE {
                self.body.extend_from_slice(pixels);
            } else {
                for px in pixels.as_chunks::<4>().0 {
                    self.format.write_pixel(&mut self.body, px[2], px[1], px[0]);
                }
            }
        }
        Ok(())
    }

    pub fn is_empty(&self) -> bool {
        self.rects == 0
    }

    pub fn finish(self) -> Vec<u8> {
        let mut message = Vec::with_capacity(self.body.len() + 4);
        message.extend_from_slice(&[0, 0]);
        message.extend_from_slice(&self.rects.to_be_bytes());
        message.extend_from_slice(&self.body);
        message
    }

    fn header(&mut self, rect: Rect, encoding: i32) {
        self.rects += 1;
        for value in [rect.x, rect.y, rect.width, rect.height] {
            self.body.extend_from_slice(&(value as u16).to_be_bytes());
        }
        self.body.extend_from_slice(&encoding.to_be_bytes());
    }
}

fn solid_colour(frame: &Frame, rect: Rect) -> Option<(u8, u8, u8)> {
    let stride = frame.width as usize * 4;
    let first = rect.y as usize * stride + rect.x as usize * 4;
    let reference = &frame.bgrx[first..first + 3];
    for row in rect.y..rect.y + rect.height {
        let start = row as usize * stride + rect.x as usize * 4;
        let pixels = &frame.bgrx[start..start + rect.width as usize * 4];
        if pixels
            .as_chunks::<4>()
            .0
            .iter()
            .any(|px| &px[..3] != reference)
        {
            return None;
        }
    }
    Some((reference[0], reference[1], reference[2]))
}

fn encode_jpeg(frame: &Frame, rect: Rect, quality: u8) -> Result<Vec<u8>, String> {
    let stride = frame.width as usize * 4;
    let mut pixels = Vec::with_capacity(rect.width as usize * rect.height as usize * 4);
    for row in rect.y..rect.y + rect.height {
        let start = row as usize * stride + rect.x as usize * 4;
        pixels.extend_from_slice(&frame.bgrx[start..start + rect.width as usize * 4]);
    }
    let mut jpeg = Vec::new();
    jpeg_encoder::Encoder::new(&mut jpeg, quality)
        .encode(
            &pixels,
            rect.width as u16,
            rect.height as u16,
            jpeg_encoder::ColorType::Bgra,
        )
        .map_err(|error| format!("JPEG encode failed: {error}"))?;
    Ok(jpeg)
}

fn write_compact_length(out: &mut Vec<u8>, len: usize) {
    out.push((len & 0x7f) as u8 | if len > 0x7f { 0x80 } else { 0 });
    if len > 0x7f {
        out.push(((len >> 7) & 0x7f) as u8 | if len > 0x3fff { 0x80 } else { 0 });
        if len > 0x3fff {
            out.push((len >> 14) as u8);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(width: u32, height: u32, fill: u8) -> Frame {
        Frame {
            width,
            height,
            bgrx: vec![fill; (width * height * 4) as usize],
        }
    }

    #[test]
    fn first_frame_is_whole_rows() {
        let rects = changed_rects(None, &frame(130, 70, 0));
        assert_eq!(
            rects,
            vec![
                Rect {
                    x: 0,
                    y: 0,
                    width: 130,
                    height: 64
                },
                Rect {
                    x: 0,
                    y: 64,
                    width: 130,
                    height: 6
                },
            ]
        );
    }

    #[test]
    fn only_changed_tiles_are_sent() {
        let previous = frame(256, 64, 0);
        let mut current = frame(256, 64, 0);
        current.bgrx[(10 * 256 + 130) * 4] = 9;
        assert_eq!(
            changed_rects(Some(&previous), &current),
            vec![Rect {
                x: 128,
                y: 0,
                width: 64,
                height: 64
            }]
        );
        assert!(changed_rects(Some(&current), &current).is_empty());
    }

    #[test]
    fn compact_length_boundaries() {
        for (len, expected) in [
            (0x7f, vec![0x7f]),
            (0x80, vec![0x80, 0x01]),
            (0x3fff, vec![0xff, 0x7f]),
            (0x4000, vec![0x80, 0x80, 0x01]),
        ] {
            let mut out = Vec::new();
            write_compact_length(&mut out, len);
            assert_eq!(out, expected);
        }
    }

    #[test]
    fn solid_rect_uses_tight_fill() {
        let encodings = ClientEncodings::from_list(&[ENCODING_TIGHT, -26]);
        let mut writer = UpdateWriter::new(PixelFormat::NATIVE, encodings);
        writer
            .rect(
                &frame(64, 64, 7),
                Rect {
                    x: 0,
                    y: 0,
                    width: 64,
                    height: 64,
                },
            )
            .unwrap();
        let message = writer.finish();
        assert_eq!(&message[..4], &[0, 0, 0, 1]);
        assert_eq!(&message[16..], &[0x80, 7, 7, 7]);
    }
}
