import { decodeMobileCanonicalBase64 } from './mobile-paired-e2ee-primitives'

// Opt into our react-native patch (`{ base64 }`, skipping base64-js) and request ArrayBuffer frames
// on web sockets so binary messages hit `websocketPayloadToUint8Sync` without async Blob reads.
export function receiveBinaryAsBase64(socket: WebSocket): WebSocket {
  if ('binaryType' in socket && socket.binaryType !== 'arraybuffer') {
    try {
      socket.binaryType = 'arraybuffer'
    } catch {
      // Ignore read-only or mock sockets that reject binaryType writes.
    }
  }
  return Object.assign(socket, { orcaBinaryAsBase64: true })
}

export function websocketPayloadToUint8Sync(value: unknown): Uint8Array | null | undefined {
  if (isBase64Binary(value)) {
    return decodeMobileCanonicalBase64(value.base64)
  }
  if (value instanceof Uint8Array) {
    return value
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value)
  }
  return undefined
}

export function websocketPayloadToUint8SyncOrAsync(
  value: unknown
): Uint8Array | null | Promise<Uint8Array | null> {
  const sync = websocketPayloadToUint8Sync(value)
  return sync !== undefined ? sync : websocketPayloadToUint8(value)
}

export async function websocketPayloadToUint8(value: unknown): Promise<Uint8Array | null> {
  const sync = websocketPayloadToUint8Sync(value)
  if (sync !== undefined) {
    return sync
  }
  if (value && typeof value === 'object' && 'arrayBuffer' in value) {
    const blob = value as { arrayBuffer: () => Promise<ArrayBuffer> }
    try {
      return new Uint8Array(await blob.arrayBuffer())
    } catch {
      return null
    }
  }
  if (typeof FileReader !== 'undefined' && value instanceof Blob) {
    return new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = () => {
        resolve(reader.result instanceof ArrayBuffer ? new Uint8Array(reader.result) : null)
      }
      reader.onerror = () => resolve(null)
      reader.readAsArrayBuffer(value)
    })
  }
  return null
}

function isBase64Binary(value: unknown): value is { base64: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'base64' in value &&
    typeof value.base64 === 'string'
  )
}
