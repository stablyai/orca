/**
 * Orca: one spare for large replays, checked out until the parser finishes.
 * @license MIT
 */

import { isFastPathOn } from './FastPath';

const LOCAL_LIMIT = 16384;
const EMPTY = new Uint32Array(0);
let spare: Uint32Array = EMPTY;

export function borrowParseBuffer(size: number): Uint32Array {
  if (isFastPathOn && size > LOCAL_LIMIT && spare.length >= size) {
    const buffer = spare;
    spare = EMPTY;
    return buffer;
  }
  return new Uint32Array(Math.max(4096, size));
}

export function releaseParseBuffer(buffer: Uint32Array): Uint32Array {
  if (!isFastPathOn || buffer.length <= LOCAL_LIMIT) {
    return buffer;
  }
  if (buffer.length > spare.length) {
    // Clear decoded text before another session can borrow the storage.
    spare = buffer.fill(0);
  }
  return EMPTY;
}
