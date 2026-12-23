import { utf8Decode } from '../util/bytes';
import { JsonObject } from './rpc-types';

export const TERMINAL_STREAM_KIND = 0x74;
export const TERMINAL_STREAM_VERSION = 1;
export const TERMINAL_STREAM_HEADER_BYTES = 16;

export const TerminalStreamOpcodeOutput = 1;
export const TerminalStreamOpcodeSnapshotStart = 2;
export const TerminalStreamOpcodeSnapshotChunk = 3;
export const TerminalStreamOpcodeSnapshotEnd = 4;
export const TerminalStreamOpcodeResized = 5;
export const TerminalStreamOpcodeError = 6;
export const TerminalStreamOpcodeMetadata = 12;
export const TerminalStreamOpcodeOutputSpan = 15;

export interface TerminalStreamFrame {
  opcode: number;
  streamId: number;
  seq: number;
  flags: number;
  payload: Uint8Array;
}

export function decodeTerminalStreamFrame(bytes: Uint8Array): TerminalStreamFrame | null {
  if (bytes.length < TERMINAL_STREAM_HEADER_BYTES) {
    return null;
  }
  if (bytes[0] !== TERMINAL_STREAM_KIND || bytes[1] !== TERMINAL_STREAM_VERSION) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const opcode = view.getUint8(2);
  const flags = view.getUint8(3);
  const streamId = view.getUint32(4, true);
  const seqHigh = view.getUint32(8, true);
  const seqLow = view.getUint32(12, true);
  return {
    opcode: opcode,
    streamId: streamId,
    seq: seqHigh * 4294967296 + seqLow,
    flags: flags,
    payload: bytes.subarray(TERMINAL_STREAM_HEADER_BYTES)
  };
}

export function decodeTerminalJson(payload: Uint8Array): JsonObject | null {
  try {
    const parsed = JSON.parse(utf8Decode(payload)) as JsonObject;
    if (parsed === null || typeof parsed !== 'object') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function decodeTerminalText(payload: Uint8Array): string {
  return utf8Decode(payload);
}

export class TerminalSnapshot {
  streamId: number;
  meta: JsonObject;
  chunks: string[];

  constructor(streamId: number, meta: JsonObject) {
    this.streamId = streamId;
    this.meta = meta;
    this.chunks = [];
  }
}
