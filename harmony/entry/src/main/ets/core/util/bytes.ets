import { util } from '@kit.ArkTS';

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_CODES: number[] = [];

for (let index = 0; index < B64_ALPHABET.length; index++) {
  B64_CODES.push(B64_ALPHABET.charCodeAt(index));
}

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (let index = 0; index < parts.length; index++) {
    total += parts[index].length;
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (let index = 0; index < parts.length; index++) {
    result.set(parts[index], offset);
    offset += parts[index].length;
  }
  return result;
}

export function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index++) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

export function utf8Encode(value: string): Uint8Array {
  if (value.length === 0) {
    return new Uint8Array(0);
  }
  const encoded = new util.TextEncoder().encodeInto(value);
  return encoded === undefined ? new Uint8Array(0) : encoded;
}

export function utf8Decode(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return '';
  }
  return new util.TextDecoder().decodeToString(bytes);
}

export function encodeBase64(bytes: Uint8Array): string {
  let output = '';
  let index = 0;
  while (index + 2 < bytes.length) {
    const chunk = (bytes[index] << 16) | (bytes[index + 1] << 8) | bytes[index + 2];
    output += B64_ALPHABET.charAt((chunk >>> 18) & 0x3f);
    output += B64_ALPHABET.charAt((chunk >>> 12) & 0x3f);
    output += B64_ALPHABET.charAt((chunk >>> 6) & 0x3f);
    output += B64_ALPHABET.charAt(chunk & 0x3f);
    index += 3;
  }
  const remaining = bytes.length - index;
  if (remaining === 1) {
    const chunk = bytes[index] << 16;
    output += B64_ALPHABET.charAt((chunk >>> 18) & 0x3f);
    output += B64_ALPHABET.charAt((chunk >>> 12) & 0x3f);
    output += '==';
  } else if (remaining === 2) {
    const chunk = (bytes[index] << 16) | (bytes[index + 1] << 8);
    output += B64_ALPHABET.charAt((chunk >>> 18) & 0x3f);
    output += B64_ALPHABET.charAt((chunk >>> 12) & 0x3f);
    output += B64_ALPHABET.charAt((chunk >>> 6) & 0x3f);
    output += '=';
  }
  return output;
}

function base64Code(code: number): number {
  if (code >= 65 && code <= 90) {
    return code - 65;
  }
  if (code >= 97 && code <= 122) {
    return code - 71;
  }
  if (code >= 48 && code <= 57) {
    return code + 4;
  }
  if (code === 43) {
    return 62;
  }
  if (code === 47) {
    return 63;
  }
  return -1;
}

export function decodeCanonicalBase64(value: string): Uint8Array | null {
  const length = value.length;
  if ((length & 3) !== 0) {
    return null;
  }
  if (length === 0) {
    return new Uint8Array(0);
  }
  let padding = 0;
  if (value.charCodeAt(length - 1) === 61) {
    padding = value.charCodeAt(length - 2) === 61 ? 2 : 1;
  }
  const dataLength = length - padding;
  const output = new Uint8Array((length >> 2) * 3 - padding);
  let outIndex = 0;
  let index = 0;
  while (index < dataLength) {
    const c0 = base64Code(value.charCodeAt(index));
    const c1 = base64Code(value.charCodeAt(index + 1));
    const isLastTwo = index + 2 >= dataLength;
    const isLastThree = index + 3 >= dataLength;
    if (c0 < 0 || c1 < 0) {
      return null;
    }
    let c2 = 0;
    let c3 = 0;
    if (!isLastTwo) {
      c2 = base64Code(value.charCodeAt(index + 2));
      if (c2 < 0) {
        return null;
      }
    }
    if (!isLastThree) {
      c3 = base64Code(value.charCodeAt(index + 3));
      if (c3 < 0) {
        return null;
      }
    }
    if (isLastTwo) {
      if ((c1 & 0x0f) !== 0) {
        return null;
      }
      output[outIndex++] = (c0 << 2) | (c1 >> 4);
    } else if (isLastThree) {
      if ((c2 & 0x03) !== 0) {
        return null;
      }
      output[outIndex++] = (c0 << 2) | (c1 >> 4);
      output[outIndex++] = ((c1 & 0x0f) << 4) | (c2 >> 2);
    } else {
      output[outIndex++] = (c0 << 2) | (c1 >> 4);
      output[outIndex++] = ((c1 & 0x0f) << 4) | (c2 >> 2);
      output[outIndex++] = ((c2 & 0x03) << 6) | c3;
    }
    index += 4;
  }
  return output;
}

export function decodeBase64(value: string): Uint8Array | null {
  return decodeCanonicalBase64(value);
}

export function decodeBase64Url(value: string): Uint8Array | null {
  let normalized = '';
  for (let index = 0; index < value.length; index++) {
    const char = value.charAt(index);
    if (char === '-') {
      normalized += '+';
    } else if (char === '_') {
      normalized += '/';
    } else if (char !== '=' && char !== '\n' && char !== '\r' && char !== ' ') {
      normalized += char;
    }
  }
  const remainder = normalized.length % 4;
  if (remainder === 2) {
    normalized += '==';
  } else if (remainder === 3) {
    normalized += '=';
  } else if (remainder === 1) {
    return null;
  }
  return decodeCanonicalBase64(normalized);
}

export function toHex(bytes: Uint8Array): string {
  const digits = '0123456789abcdef';
  let output = '';
  for (let index = 0; index < bytes.length; index++) {
    const value = bytes[index];
    output += digits.charAt((value >> 4) & 0x0f);
    output += digits.charAt(value & 0x0f);
  }
  return output;
}

export function fromHex(value: string): Uint8Array | null {
  if ((value.length & 1) !== 0) {
    return null;
  }
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    const high = hexValue(value.charCodeAt(index * 2));
    const low = hexValue(value.charCodeAt(index * 2 + 1));
    if (high < 0 || low < 0) {
      return null;
    }
    bytes[index] = (high << 4) | low;
  }
  return bytes;
}

function hexValue(code: number): number {
  if (code >= 48 && code <= 57) {
    return code - 48;
  }
  if (code >= 97 && code <= 102) {
    return code - 87;
  }
  if (code >= 65 && code <= 70) {
    return code - 55;
  }
  return -1;
}

export function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

export function uint32BE(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  writeUint32BE(bytes, 0, value);
  return bytes;
}

export function writeUint64BE(target: Uint8Array, offset: number, value: number): void {
  const high = Math.floor(value / 4294967296);
  const low = value - high * 4294967296;
  writeUint32BE(target, offset, high);
  writeUint32BE(target, offset + 4, low);
}
