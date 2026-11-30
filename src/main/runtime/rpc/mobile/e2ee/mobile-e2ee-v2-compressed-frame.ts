import { gzipSync } from 'node:zlib'
import {
  COMPRESSED_FRAME_HEADER_BYTES,
  COMPRESSED_FRAMES_CLIENT_CAPABILITY,
  COMPRESSED_FRAME_MIN_BYTES,
  compressedFramesDisabled,
  encodeCompressedFrame
} from '../../../../../shared/remote-runtime/e2ee/paired-e2ee-compressed-frame'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { DesktopMobileE2EEV2OutboundItem } from './mobile-e2ee-v2-desktop-outbound'
import type { RpcBinarySendOptions } from '../../transports/rpc-binary-sender'

/** Gzips large text, and binary its sender marked compressible, for clients that read compressed frames. */
export function compressMobileE2EEV2Item(
  item: DesktopMobileE2EEV2OutboundItem,
  clientCapabilities: readonly RuntimeCapability[],
  options?: RpcBinarySendOptions
): DesktopMobileE2EEV2OutboundItem {
  // Why: screencast JPEGs never shrink, so binary is gzipped only when its sender knows it is text-like.
  const eligible = item.kind === 'text' || options?.compressible === true
  if (
    !eligible ||
    // Clients then read plain frames, as from older hosts.
    compressedFramesDisabled() ||
    item.plaintext.length < COMPRESSED_FRAME_MIN_BYTES ||
    !clientCapabilities.includes(COMPRESSED_FRAMES_CLIENT_CAPABILITY)
  ) {
    return item
  }
  const payload = item.kind === 'text' ? Buffer.from(item.plaintext, 'utf8') : item.plaintext
  // Why: terminal binary streams continuously on the main thread; level 1 keeps ~95% of the saving at 2-4x less CPU.
  const gzipped = gzipSync(payload, item.kind === 'binary' ? { level: 1 } : undefined)
  // Why: already-dense payloads can grow under gzip + the 6-byte header, and near the frame cap that trips 1013.
  if (gzipped.byteLength + COMPRESSED_FRAME_HEADER_BYTES >= payload.byteLength) {
    return item
  }
  return {
    kind: 'binary',
    plaintext: encodeCompressedFrame({
      payloadKind: item.kind,
      inflatedByteLength: payload.byteLength,
      gzipped
    })
  }
}
