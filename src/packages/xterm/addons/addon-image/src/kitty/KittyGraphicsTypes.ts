/**
 * Copyright (c) 2026 The xterm.js authors. All rights reserved.
 * @license MIT
 *
 * Kitty graphics protocol types, constants, and parsing utilities.
 */

import type Base64Decoder from 'xterm-wasm-parts/lib/base64/Base64Decoder.wasm';

// Kitty graphics protocol action types.
// See: https://sw.kovidgoyal.net/kitty/graphics-protocol/#control-data-reference under key 'a'.
export const enum KittyAction {
  TRANSMIT = 't',
  TRANSMIT_DISPLAY = 'T',
  QUERY = 'q',
  PLACEMENT = 'p',
  DELETE = 'd'
}

// Kitty graphics protocol format types.
// See: https://sw.kovidgoyal.net/kitty/graphics-protocol/#control-data-reference
export const enum KittyFormat {
  RGB = 24,
  RGBA = 32,
  PNG = 100
}

// Kitty graphics protocol compression types.
// See: https://sw.kovidgoyal.net/kitty/graphics-protocol/#control-data-reference under key 'o'.
export const enum KittyCompression {
  NONE = '',
  ZLIB = 'z'
}

// Kitty graphics protocol control data keys.
// See: https://sw.kovidgoyal.net/kitty/graphics-protocol/#control-data-reference
export const enum KittyKey {
  // Action to perform (t=transmit, T=transmit+display, q=query, p=placement, d=delete)
  ACTION = 'a',
  // Image format (24=RGB, 32=RGBA, 100=PNG)
  FORMAT = 'f',
  // Image ID for referencing stored images
  ID = 'i',
  // Image number (alternative to ID, terminal assigns ID)
  IMAGE_NUMBER = 'I',
  // Source image width in pixels
  WIDTH = 's',
  // Source image height in pixels
  HEIGHT = 'v',
  // The left edge (in pixels) of the image area to display
  X_OFFSET = 'x',
  // The top edge (in pixels) of the image area to display
  Y_OFFSET = 'y',
  // Width (in pixels) of the source rectangle to display
  SOURCE_WIDTH = 'w',
  // Height (in pixels) of the source rectangle to display
  SOURCE_HEIGHT = 'h',
  // Horizontal offset (in pixels) within the first cell
  X_PLACEMENT_OFFSET = 'X',
  // Vertical offset (in pixels) within the first cell
  Y_PLACEMENT_OFFSET = 'Y',
  // Number of terminal columns to display the image over
  COLUMNS = 'c',
  // Number of terminal rows to display the image over
  ROWS = 'r',
  // More data flag (1=more chunks coming, 0=final chunk)
  MORE = 'm',
  // Compression type (z=zlib). This is essential for chunking larger images.
  COMPRESSION = 'o',
  // Quiet mode (1=suppress OK responses, 2=suppress error responses)
  QUIET = 'q',
  // Cursor movement policy (0=move cursor after image, 1=don't move cursor)
  CURSOR_MOVEMENT = 'C',
  // Z-index for image layering (negative = behind text, 0+ = on top)
  Z_INDEX = 'z',
  // Transmission medium (d=direct, f=file, t=temp file, s=shared memory)
  TRANSMISSION = 't',
  // Delete selector (a/A=all, i/I=by id, c/C=at cursor, etc.) — only used when a=d
  DELETE_SELECTOR = 'd',
  // Placement ID for targeting specific placements
  PLACEMENT_ID = 'p',
  // Orca: one-based screen cell to draw at instead of the cursor, for a host that rebuilds a screen.
  SCREEN_ROW = 'R',
  SCREEN_COLUMN = 'L',
  // U=1 creates a prototype for placeholder cells without placing cursor tiles.
  UNICODE_PLACEHOLDER = 'U',
  FILE_OFFSET = 'O',
  FILE_SIZE = 'S'
}

// Pixel format constants
export const enum KittyPixelConstants {
  BYTES_PER_PIXEL_RGB = 3,
  BYTES_PER_PIXEL_RGBA = 4,
  ALPHA_OPAQUE = 255
}

// Parsed Kitty graphics command.
export interface IKittyCommand {
  action?: string;
  format?: number;
  id?: number;
  imageNumber?: number;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  sourceWidth?: number;
  sourceHeight?: number;
  xOffset?: number;
  yOffset?: number;
  columns?: number;
  rows?: number;
  more?: number;
  quiet?: number;
  cursorMovement?: number;
  zIndex?: number;
  transmission?: string;
  fileOffset?: number;
  fileSize?: number;
  deleteSelector?: string;
  placementId?: number;
  compression?: string;
  unicodePlaceholder?: number;
  screenRow?: number;
  screenColumn?: number;
  payload?: string;
}

// Pending chunked transmission state.
// Stores metadata from the first chunk while accumulating decoded payload data.
export interface IPendingTransmission {
  // The parsed command from the first chunk (contains action, format, dimensions, etc.)
  cmd: IKittyCommand;
  // Decoder used across chunked payloads
  decoder: Base64Decoder;
  // Total encoded (base64) bytes received across all chunks - for size limit enforcement
  totalEncodedSize: number;
  // Whether any chunk has failed to decode
  decodeError: boolean;
}

// Stored Kitty image data.
export interface IKittyImageData {
  id: number;
  // Decoded image data stored as Blob (off JS heap) to avoid 2GB heap limit
  data: Blob;
  width: number;
  height: number;
  format: 24 | 32 | 100;
  compression?: string;
  // Decoded pixels, kept once a client places the image again.
  bitmap?: ImageBitmap;
}

export interface IVirtualPlacement {
  placementId: number;
  // Orca: undefined once the pixels were evicted; the encoded image brings them back when they show again.
  storageId: number | undefined;
  cols: number;
  rows: number;
  cmd: IKittyCommand;
  // Shown source pixels, and the share of them the stored bitmap holds.
  sourceWidth: number;
  sourceHeight: number;
  scale: number;
  loading?: boolean;
  // What was off screen when there was no room for it; tried again once that changes.
  refusedAt?: string;
}

// Parses Kitty graphics control data into a command object.
export function parseKittyCommand(data: string): IKittyCommand {
  const cmd: IKittyCommand = {};
  const parts = data.split(',');

  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;

    const key = part.substring(0, eqIdx);
    const value = part.substring(eqIdx + 1);

    // Handle string keys first
    if (key === KittyKey.ACTION) {
      cmd.action = value;
      continue;
    }
    if (key === KittyKey.COMPRESSION) {
      cmd.compression = value;
      continue;
    }
    if (key === KittyKey.TRANSMISSION) {
      cmd.transmission = value;
      continue;
    }
    if (key === KittyKey.DELETE_SELECTOR) {
      cmd.deleteSelector = value;
      continue;
    }
    const numValue = parseInt(value, 10);
    switch (key) {
      case KittyKey.FILE_OFFSET: cmd.fileOffset = Number(value); break;
      case KittyKey.FILE_SIZE: cmd.fileSize = Number(value); break;
      case KittyKey.FORMAT: cmd.format = numValue; break;
      case KittyKey.ID: cmd.id = numValue; break;
      case KittyKey.IMAGE_NUMBER: cmd.imageNumber = numValue; break;
      case KittyKey.WIDTH: cmd.width = numValue; break;
      case KittyKey.HEIGHT: cmd.height = numValue; break;
      case KittyKey.X_OFFSET: cmd.x = numValue; break;
      case KittyKey.Y_OFFSET: cmd.y = numValue; break;
      case KittyKey.SOURCE_WIDTH: cmd.sourceWidth = numValue; break;
      case KittyKey.SOURCE_HEIGHT: cmd.sourceHeight = numValue; break;
      case KittyKey.X_PLACEMENT_OFFSET: cmd.xOffset = numValue; break;
      case KittyKey.Y_PLACEMENT_OFFSET: cmd.yOffset = numValue; break;
      case KittyKey.COLUMNS: cmd.columns = numValue; break;
      case KittyKey.ROWS: cmd.rows = numValue; break;
      case KittyKey.MORE: cmd.more = numValue; break;
      case KittyKey.QUIET: cmd.quiet = numValue; break;
      case KittyKey.CURSOR_MOVEMENT: cmd.cursorMovement = numValue; break;
      case KittyKey.Z_INDEX: cmd.zIndex = numValue; break;
      case KittyKey.PLACEMENT_ID: cmd.placementId = numValue; break;
      case KittyKey.SCREEN_ROW: cmd.screenRow = numValue; break;
      case KittyKey.SCREEN_COLUMN: cmd.screenColumn = numValue; break;
      case KittyKey.UNICODE_PLACEHOLDER: cmd.unicodePlaceholder = numValue; break;
    }
  }

  return cmd;
}


// Source patches can only name files included in the published package.

export const PLACEHOLDER_CHAR = 0x10EEEE;

// Protocol table order; values are one-based so zero can mean an omitted diacritic.
export const PLACEHOLDER_DIACRITICS: readonly number[] = [
  0x305, 0x30D, 0x30E, 0x310, 0x312, 0x33D, 0x33E, 0x33F, 0x346, 0x34A,
  0x34B, 0x34C, 0x350, 0x351, 0x352, 0x357, 0x35B, 0x363, 0x364, 0x365,
  0x366, 0x367, 0x368, 0x369, 0x36A, 0x36B, 0x36C, 0x36D, 0x36E, 0x36F,
  0x483, 0x484, 0x485, 0x486, 0x487, 0x592, 0x593, 0x594, 0x595, 0x597,
  0x598, 0x599, 0x59C, 0x59D, 0x59E, 0x59F, 0x5A0, 0x5A1, 0x5A8, 0x5A9,
  0x5AB, 0x5AC, 0x5AF, 0x5C4, 0x610, 0x611, 0x612, 0x613, 0x614, 0x615,
  0x616, 0x617, 0x657, 0x658, 0x659, 0x65A, 0x65B, 0x65D, 0x65E, 0x6D6,
  0x6D7, 0x6D8, 0x6D9, 0x6DA, 0x6DB, 0x6DC, 0x6DF, 0x6E0, 0x6E1, 0x6E2,
  0x6E4, 0x6E7, 0x6E8, 0x6EB, 0x6EC, 0x730, 0x732, 0x733, 0x735, 0x736,
  0x73A, 0x73D, 0x73F, 0x740, 0x741, 0x743, 0x745, 0x747, 0x749, 0x74A,
  0x7EB, 0x7EC, 0x7ED, 0x7EE, 0x7EF, 0x7F0, 0x7F1, 0x7F3, 0x816, 0x817,
  0x818, 0x819, 0x81B, 0x81C, 0x81D, 0x81E, 0x81F, 0x820, 0x821, 0x822,
  0x823, 0x825, 0x826, 0x827, 0x829, 0x82A, 0x82B, 0x82C, 0x82D, 0x951,
  0x953, 0x954, 0xF82, 0xF83, 0xF86, 0xF87, 0x135D, 0x135E, 0x135F, 0x17DD,
  0x193A, 0x1A17, 0x1A75, 0x1A76, 0x1A77, 0x1A78, 0x1A79, 0x1A7A, 0x1A7B, 0x1A7C,
  0x1B6B, 0x1B6D, 0x1B6E, 0x1B6F, 0x1B70, 0x1B71, 0x1B72, 0x1B73, 0x1CD0, 0x1CD1,
  0x1CD2, 0x1CDA, 0x1CDB, 0x1CE0, 0x1DC0, 0x1DC1, 0x1DC3, 0x1DC4, 0x1DC5, 0x1DC6,
  0x1DC7, 0x1DC8, 0x1DC9, 0x1DCB, 0x1DCC, 0x1DD1, 0x1DD2, 0x1DD3, 0x1DD4, 0x1DD5,
  0x1DD6, 0x1DD7, 0x1DD8, 0x1DD9, 0x1DDA, 0x1DDB, 0x1DDC, 0x1DDD, 0x1DDE, 0x1DDF,
  0x1DE0, 0x1DE1, 0x1DE2, 0x1DE3, 0x1DE4, 0x1DE5, 0x1DE6, 0x1DFE, 0x20D0, 0x20D1,
  0x20D4, 0x20D5, 0x20D6, 0x20D7, 0x20DB, 0x20DC, 0x20E1, 0x20E7, 0x20E9, 0x20F0,
  0x2CEF, 0x2CF0, 0x2CF1, 0x2DE0, 0x2DE1, 0x2DE2, 0x2DE3, 0x2DE4, 0x2DE5, 0x2DE6,
  0x2DE7, 0x2DE8, 0x2DE9, 0x2DEA, 0x2DEB, 0x2DEC, 0x2DED, 0x2DEE, 0x2DEF, 0x2DF0,
  0x2DF1, 0x2DF2, 0x2DF3, 0x2DF4, 0x2DF5, 0x2DF6, 0x2DF7, 0x2DF8, 0x2DF9, 0x2DFA,
  0x2DFB, 0x2DFC, 0x2DFD, 0x2DFE, 0x2DFF, 0xA66F, 0xA67C, 0xA67D, 0xA6F0, 0xA6F1,
  0xA8E0, 0xA8E1, 0xA8E2, 0xA8E3, 0xA8E4, 0xA8E5, 0xA8E6, 0xA8E7, 0xA8E8, 0xA8E9,
  0xA8EA, 0xA8EB, 0xA8EC, 0xA8ED, 0xA8EE, 0xA8EF, 0xA8F0, 0xA8F1, 0xAAB0, 0xAAB2,
  0xAAB3, 0xAAB7, 0xAAB8, 0xAABE, 0xAABF, 0xAAC1, 0xFE20, 0xFE21, 0xFE22, 0xFE23,
  0xFE24, 0xFE25, 0xFE26, 0x10A0F, 0x10A38, 0x1D185, 0x1D186, 0x1D187, 0x1D188, 0x1D189,
  0x1D1AA, 0x1D1AB, 0x1D1AC, 0x1D1AD, 0x1D242, 0x1D243, 0x1D244,
];

const PLACEHOLDER_DIACRITIC_VALUES: Map<number, number> = new Map();
for (let i = 0; i < PLACEHOLDER_DIACRITICS.length; ++i) {
  PLACEHOLDER_DIACRITIC_VALUES.set(PLACEHOLDER_DIACRITICS[i], i + 1);
}

// Zero values may inherit from the preceding placeholder cell.
export interface IPlaceholderLocation {
  row: number;
  column: number;
  highByte: number;
}

function placeholderDiacriticValue(mark: string | undefined): number {
  return mark === undefined ? 0 : PLACEHOLDER_DIACRITIC_VALUES.get(mark.codePointAt(0) ?? -1) ?? -1;
}

export function decodePlaceholderLocation(chars: string): IPlaceholderLocation {
  const [, row, column, highByte] = chars;
  return {
    row: placeholderDiacriticValue(row),
    column: placeholderDiacriticValue(column),
    highByte: placeholderDiacriticValue(highByte)
  };
}
