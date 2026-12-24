import {
  BRIDGE_MAX_MESSAGE_BYTES,
  BRIDGE_MAX_REPLY_BYTES,
  BRIDGE_PROTOCOL_VERSION
} from './route-model';

export interface BridgeReplySplit {
  ok: boolean;
  frames: string[];
  refusal: string;
}

const BRIDGE_MAX_REPLY_PARTS = 64;

export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function isValidBridgeId(id: string): boolean {
  return /^[A-Za-z0-9_-]{22}$/.test(id);
}

function partHead(head: string, index: number, of: number): string {
  return `${head}"part":{"i":${index},"of":${of}},"chunk":`;
}

function splitsSurrogatePair(serialized: string, end: number): boolean {
  if (end >= serialized.length) {
    return false;
  }
  const last = serialized.charCodeAt(end - 1);
  const next = serialized.charCodeAt(end);
  return last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}

interface ChunkSlice {
  end: number;
  escaped: string;
}

function nextChunk(serialized: string, start: number, envelopeBytes: number): ChunkSlice {
  let end = Math.min(serialized.length, start + BRIDGE_MAX_MESSAGE_BYTES);
  let escaped = JSON.stringify(serialized.slice(start, end));
  for (let guard = 0; guard < 32; guard++) {
    const bytes = envelopeBytes + utf8ByteLength(escaped);
    if (end - start <= 1 || bytes <= BRIDGE_MAX_MESSAGE_BYTES) {
      break;
    }
    const scaled = Math.floor((end - start) * (BRIDGE_MAX_MESSAGE_BYTES / bytes));
    end = start + Math.max(1, Math.min(scaled, end - start - 1));
    escaped = JSON.stringify(serialized.slice(start, end));
  }
  if (end - start > 1 && splitsSurrogatePair(serialized, end)) {
    end -= 1;
    escaped = JSON.stringify(serialized.slice(start, end));
  }
  return { end: end, escaped: escaped };
}

export function splitBridgeReply(id: string, serialized: string): BridgeReplySplit {
  const payloadBytes = utf8ByteLength(serialized);
  if (payloadBytes > BRIDGE_MAX_REPLY_BYTES) {
    return { ok: false, frames: [], refusal: 'reply-too-large' };
  }
  const head = `{"v":${BRIDGE_PROTOCOL_VERSION},"type":"reply","id":${JSON.stringify(id)},`;
  const wholeHead = `${head}"payload":`;
  if (utf8ByteLength(wholeHead) + payloadBytes + 1 <= BRIDGE_MAX_MESSAGE_BYTES) {
    return {
      ok: true,
      frames: [`${wholeHead}${serialized}}`],
      refusal: ''
    };
  }
  const envelopeBytes =
    utf8ByteLength(partHead(head, BRIDGE_MAX_REPLY_PARTS, BRIDGE_MAX_REPLY_PARTS)) + 1;
  const chunks: string[] = [];
  let start = 0;
  for (let guard = 0; guard < BRIDGE_MAX_REPLY_PARTS * 4; guard++) {
    if (start >= serialized.length) {
      break;
    }
    const slice = nextChunk(serialized, start, envelopeBytes);
    if (slice.end <= start) {
      return { ok: false, frames: [], refusal: 'malformed-json' };
    }
    chunks.push(slice.escaped);
    start = slice.end;
  }
  if (start < serialized.length) {
    return { ok: false, frames: [], refusal: 'reply-too-large' };
  }
  const frames: string[] = [];
  for (let index = 0; index < chunks.length; index++) {
    frames.push(`${partHead(head, index, chunks.length)}${chunks[index]}}`);
  }
  return { ok: true, frames: frames, refusal: '' };
}

export function buildErrorFrame(id: string, message: string): string {
  const error: Record<string, Object> = {};
  error['category'] = 'Error';
  error['message'] = message;
  error['isRpcDeliveryUnknown'] = false;
  const frame: Record<string, Object> = {};
  frame['v'] = BRIDGE_PROTOCOL_VERSION;
  frame['type'] = 'error';
  frame['id'] = id;
  frame['error'] = error;
  return JSON.stringify(frame);
}
