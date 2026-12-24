import { utf8Decode } from '../util/bytes';
import { JsonObject } from './rpc-types';

export const SCREENCAST_KIND = 0x62;
export const SCREENCAST_VERSION = 1;
export const SCREENCAST_HEADER_BYTES = 16;

export interface ScreencastFrame {
  seq: number;
  format: string;
  metadata: JsonObject;
  image: Uint8Array;
}

export function decodeScreencastFrame(bytes: Uint8Array): ScreencastFrame | null {
  if (bytes.length < SCREENCAST_HEADER_BYTES) {
    return null;
  }
  if (bytes[0] !== SCREENCAST_KIND || bytes[1] !== SCREENCAST_VERSION) {
    return null;
  }
  if (bytes[2] !== 1) {
    return null;
  }
  const formatByte = bytes[3];
  const format = formatByte === 1 ? 'jpeg' : formatByte === 2 ? 'png' : null;
  if (format === null) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seq = view.getUint32(4, true);
  const metadataLength = view.getUint32(8, true);
  if (view.getUint32(12, true) !== 0) {
    return null;
  }
  const imageStart = SCREENCAST_HEADER_BYTES + metadataLength;
  if (imageStart > bytes.byteLength) {
    return null;
  }
  let metadata: JsonObject;
  try {
    const decoded = JSON.parse(
      utf8Decode(bytes.subarray(SCREENCAST_HEADER_BYTES, imageStart))
    ) as JsonObject;
    if (decoded === null || typeof decoded !== 'object') {
      return null;
    }
    metadata = decoded;
  } catch {
    return null;
  }
  return {
    seq: seq,
    format: format,
    metadata: metadata,
    image: bytes.subarray(imageStart)
  };
}
