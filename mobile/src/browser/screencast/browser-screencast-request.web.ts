import { BRIDGE_MAX_MESSAGE_BYTES } from '../../mobile-web-shell/bridge/protocol/bridge-caps'
import { BRIDGE_PROTOCOL_VERSION } from '../../mobile-web-shell/bridge/protocol/bridge-frame-fields'
import { METADATA_KEYS } from './browser-screencast-protocol'
import {
  assembleMobileBrowserScreencastRequest,
  shouldSizeDesktopBrowserToPane,
  type BrowserStreamLayout,
  type MobileBrowserScreencastRequest,
  type MobileBrowserViewMode
} from './browser-screencast-request-parameters'

// Q72 noise reached 0.565 bytes/pixel on small viewports. Leave room for JPEG block rounding.
const WORST_CASE_JPEG_BYTES_PER_PIXEL = 0.58

// Bound widest finite double JSON: sign, 0., five zeros and 17 significant digits (-0.0000012345678901234567); exponential form is shorter.
// Plausible widths are insufficient: underestimating metadata can push frame over cap.
const WIDEST_JSON_DOUBLE_CHARS = 25

/** `JSON.stringify(0)`, which is what the skeleton below spends per metadata field before widening. */
const NARROWEST_JSON_DOUBLE_CHARS = 1

// Derive envelope bound from real protocol shape: longest correlation id, MAX_SAFE_INTEGER counters and every metadata field widened to finite-double maximum.
// Budget cannot predict unknown loose metadata or letterboxed web frames; shell drops over-cap frames.
function binaryEventEnvelopeBytes(): number {
  const skeleton = JSON.stringify({
    v: BRIDGE_PROTOCOL_VERSION,
    type: 'event',
    id: 'a'.repeat(22),
    seq: Number.MAX_SAFE_INTEGER,
    binary: {
      b64: '',
      format: 'jpeg',
      frameSeq: Number.MAX_SAFE_INTEGER,
      metadata: Object.fromEntries(METADATA_KEYS.map((key) => [key, 0]))
    }
  }).length
  return skeleton + METADATA_KEYS.length * (WIDEST_JSON_DOUBLE_CHARS - NARROWEST_JSON_DOUBLE_CHARS)
}

// Each whole base64 group carries three bytes. Keep the live stream safe even on older hosts.
const MAX_IMAGE_BYTES = Math.floor((BRIDGE_MAX_MESSAGE_BYTES - binaryEventEnvelopeBytes()) / 4) * 3
const LIVE_FRAME_AREA = Math.floor(MAX_IMAGE_BYTES / WORST_CASE_JPEG_BYTES_PER_PIXEL)

/** Web sibling: the same request, with pane-sized views held inside the 640 KiB bridge frame cap. */
export function buildMobileBrowserScreencastRequest(
  layout: BrowserStreamLayout | null,
  pixelRatio: number,
  viewMode: MobileBrowserViewMode = 'web',
  windowSize: BrowserStreamLayout | null = null
): MobileBrowserScreencastRequest | null {
  const sizeDesktopToPane = viewMode === 'web' && shouldSizeDesktopBrowserToPane(layout, windowSize)
  const sizesViewportToPane = viewMode === 'mobile' || sizeDesktopToPane
  return assembleMobileBrowserScreencastRequest(layout, pixelRatio, viewMode, {
    sizeDesktopToPane,
    frameAreaBudget: sizesViewportToPane ? LIVE_FRAME_AREA : undefined,
    maxStillFrameBytes: sizesViewportToPane ? MAX_IMAGE_BYTES : undefined
  })
}
