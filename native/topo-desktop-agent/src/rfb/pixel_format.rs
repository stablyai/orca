/// RFB PIXEL_FORMAT (RFC 6143 §7.4).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PixelFormat {
    pub bits_per_pixel: u8,
    pub depth: u8,
    pub big_endian: bool,
    pub true_colour: bool,
    pub red_max: u16,
    pub green_max: u16,
    pub blue_max: u16,
    pub red_shift: u8,
    pub green_shift: u8,
    pub blue_shift: u8,
}

impl PixelFormat {
    /// Matches the captured frame's B, G, R, X byte order, so Raw needs no conversion.
    pub const NATIVE: PixelFormat = PixelFormat {
        bits_per_pixel: 32,
        depth: 24,
        big_endian: false,
        true_colour: true,
        red_max: 255,
        green_max: 255,
        blue_max: 255,
        red_shift: 16,
        green_shift: 8,
        blue_shift: 0,
    };

    pub fn to_bytes(self) -> [u8; 16] {
        let mut out = [0u8; 16];
        out[0] = self.bits_per_pixel;
        out[1] = self.depth;
        out[2] = self.big_endian as u8;
        out[3] = self.true_colour as u8;
        out[4..6].copy_from_slice(&self.red_max.to_be_bytes());
        out[6..8].copy_from_slice(&self.green_max.to_be_bytes());
        out[8..10].copy_from_slice(&self.blue_max.to_be_bytes());
        out[10] = self.red_shift;
        out[11] = self.green_shift;
        out[12] = self.blue_shift;
        out
    }

    pub fn from_bytes(bytes: &[u8; 16]) -> Result<Self, String> {
        let format = PixelFormat {
            bits_per_pixel: bytes[0],
            depth: bytes[1],
            big_endian: bytes[2] != 0,
            true_colour: bytes[3] != 0,
            red_max: u16::from_be_bytes([bytes[4], bytes[5]]),
            green_max: u16::from_be_bytes([bytes[6], bytes[7]]),
            blue_max: u16::from_be_bytes([bytes[8], bytes[9]]),
            red_shift: bytes[10],
            green_shift: bytes[11],
            blue_shift: bytes[12],
        };
        if !format.true_colour || !matches!(format.bits_per_pixel, 8 | 16 | 32) {
            return Err("only true-colour 8/16/32-bit pixel formats are supported".into());
        }
        Ok(format)
    }

    pub fn bytes_per_pixel(self) -> usize {
        self.bits_per_pixel as usize / 8
    }

    pub fn pack(self, r: u8, g: u8, b: u8) -> u32 {
        let scale = |value: u8, max: u16| (value as u32 * max as u32 + 127) / 255;
        (scale(r, self.red_max) << self.red_shift)
            | (scale(g, self.green_max) << self.green_shift)
            | (scale(b, self.blue_max) << self.blue_shift)
    }

    pub fn write_pixel(self, out: &mut Vec<u8>, r: u8, g: u8, b: u8) {
        let value = self.pack(r, g, b);
        let bytes = if self.big_endian {
            value.to_be_bytes()
        } else {
            value.to_le_bytes()
        };
        let n = self.bytes_per_pixel();
        if self.big_endian {
            out.extend_from_slice(&bytes[4 - n..]);
        } else {
            out.extend_from_slice(&bytes[..n]);
        }
    }

    /// Tight's compact TPIXEL: three colour bytes when 32bpp depth-24 fits, else a full pixel.
    pub fn write_tight_pixel(self, out: &mut Vec<u8>, r: u8, g: u8, b: u8) {
        let compact = self.bits_per_pixel == 32
            && self.depth == 24
            && self.red_max == 255
            && self.green_max == 255
            && self.blue_max == 255;
        if !compact {
            self.write_pixel(out, r, g, b);
            return;
        }
        let value = self.pack(r, g, b);
        let le = value.to_le_bytes();
        let all_low = self.red_shift < 24 && self.green_shift < 24 && self.blue_shift < 24;
        let colour_bytes = if all_low { &le[0..3] } else { &le[1..4] };
        if self.big_endian {
            out.extend(colour_bytes.iter().rev());
        } else {
            out.extend_from_slice(colour_bytes);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_round_trips() {
        let bytes = PixelFormat::NATIVE.to_bytes();
        assert_eq!(
            PixelFormat::from_bytes(&bytes).unwrap(),
            PixelFormat::NATIVE
        );
    }

    #[test]
    fn novnc_format_writes_rgb_order() {
        let novnc = PixelFormat {
            red_shift: 0,
            green_shift: 8,
            blue_shift: 16,
            ..PixelFormat::NATIVE
        };
        let mut out = Vec::new();
        novnc.write_pixel(&mut out, 1, 2, 3);
        assert_eq!(out, [1, 2, 3, 0]);
        out.clear();
        novnc.write_tight_pixel(&mut out, 1, 2, 3);
        assert_eq!(out, [1, 2, 3]);
    }

    #[test]
    fn rgb565_packs_two_bytes() {
        let rgb565 = PixelFormat {
            bits_per_pixel: 16,
            depth: 16,
            red_max: 31,
            green_max: 63,
            blue_max: 31,
            red_shift: 11,
            green_shift: 5,
            blue_shift: 0,
            ..PixelFormat::NATIVE
        };
        let mut out = Vec::new();
        rgb565.write_pixel(&mut out, 255, 255, 255);
        assert_eq!(out, [0xff, 0xff]);
    }
}
