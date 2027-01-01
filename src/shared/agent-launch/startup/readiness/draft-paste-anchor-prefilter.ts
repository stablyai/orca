export type MarkerAnchorVariant = {
  enter: string
  exit: string
  /** The exit ends the agent session, so a marker hit before it does not count as ready. */
  revokesMarker?: boolean
}

export type ReadyMarker = string | RegExp | ((text: string) => boolean)

/** Per-variant memory: whether its takeover holds and the marker window it owns. */
export type AnchorScanState = MarkerAnchorVariant & {
  marker: ReadyMarker
  /** Longest anchor minus one: rejoins a split anchor; a shorter exit fits only while disarmed, where it is ignored. */
  carryChars: number
  /** Text the marker vetoed; dropped before truncation so a cut cannot strip the context behind the veto. */
  rejectedMarker?: string
  sawMarkerAnchor: boolean
  postAnchorRecent: string
}

export const DEC_PRIVATE_CSI_PREFIX = '\x1b[?'
const ESC_CODE_UNIT = 0x1b
const LEFT_BRACKET_CODE_UNIT = 0x5b
const QUESTION_CODE_UNIT = 0x3f

export function hasPrivateCsiInChunkOrSeam(
  prevTail: string,
  tailHasPrivateCsi: boolean,
  data: string
): boolean {
  if (tailHasPrivateCsi || data.includes(DEC_PRIVATE_CSI_PREFIX)) {
    return true
  }
  const tailLen = prevTail.length
  if (tailLen === 0 || data.length === 0) {
    return false
  }
  const tailLast = prevTail.charCodeAt(tailLen - 1)
  if (tailLast === ESC_CODE_UNIT) {
    return (
      data.length >= 2 &&
      data.charCodeAt(0) === LEFT_BRACKET_CODE_UNIT &&
      data.charCodeAt(1) === QUESTION_CODE_UNIT
    )
  }
  if (
    tailLast === LEFT_BRACKET_CODE_UNIT &&
    tailLen >= 2 &&
    prevTail.charCodeAt(tailLen - 2) === ESC_CODE_UNIT
  ) {
    return data.charCodeAt(0) === QUESTION_CODE_UNIT
  }
  return false
}

export function trailingPrivateCsiPrefix(prevTail: string, data: string): string {
  const len = data.length
  if (len === 0) {
    return prevTail
  }
  const last = data.charCodeAt(len - 1)
  if (last === ESC_CODE_UNIT) {
    return '\x1b'
  }
  if (last === LEFT_BRACKET_CODE_UNIT) {
    if (len >= 2) {
      return data.charCodeAt(len - 2) === ESC_CODE_UNIT ? '\x1b[' : ''
    }
    return prevTail.length > 0 && prevTail.charCodeAt(prevTail.length - 1) === ESC_CODE_UNIT
      ? '\x1b['
      : ''
  }
  return ''
}

export function advanceAnchorStreamTail(
  prevTail: string,
  data: string,
  maxCarryChars: number
): string {
  if (maxCarryChars <= 0) {
    return ''
  }
  return data.length >= maxCarryChars
    ? data.slice(-maxCarryChars)
    : `${prevTail}${data}`.slice(-maxCarryChars)
}

/** Track one variant's anchor in stream order so markers count only while it holds; exit revokes and re-entry re-arms. */
export function scanAnchorVariant(
  state: AnchorScanState,
  streamTail: string,
  data: string
): boolean {
  // Carry only split-anchor bytes so prior output cannot create a second enter/leave transition.
  const carry =
    streamTail.length <= state.carryChars ? streamTail : streamTail.slice(-state.carryChars)
  const carriedLength = carry.length
  const window = carriedLength === 0 ? data : `${carry}${data}`
  let cursor = 0
  // A hit still reads the chunk's later exits, so a vetoed ready cannot outlive its takeover.
  let fired = false
  while (cursor < window.length) {
    if (!state.sawMarkerAnchor) {
      const enterIndex = window.indexOf(state.enter, cursor)
      if (enterIndex === -1) {
        return fired
      }
      state.sawMarkerAnchor = true
      state.postAnchorRecent = ''
      cursor = enterIndex + state.enter.length
      continue
    }
    const leaveIndex = window.indexOf(state.exit, cursor)
    // Carry rejoins anchors only; replaying it into postAnchorRecent could fabricate a marker at the duplicated seam.
    const segmentStart = Math.max(cursor, carriedLength)
    const segment =
      leaveIndex === -1 ? window.slice(segmentStart) : window.slice(segmentStart, leaveIndex)
    const combined = state.postAnchorRecent + segment
    const hit = containsMarker(combined, state.marker)
    fired ||= hit
    if (leaveIndex === -1) {
      // A hit is not kept, so a vetoed ready waits for a new marker.
      if (!hit) {
        // A miss means the marker vetoed every complete occurrence; NUL keeps later text from rejoining the veto context.
        const retained = state.rejectedMarker
          ? combined.replaceAll(state.rejectedMarker, '\0')
          : combined
        state.postAnchorRecent = retained.slice(-512)
      }
      return fired
    }
    state.sawMarkerAnchor = false
    if (state.revokesMarker) {
      fired = false
    }
    state.postAnchorRecent = ''
    cursor = leaveIndex + state.exit.length
  }
  return fired
}

function containsMarker(text: string, marker: ReadyMarker): boolean {
  if (typeof marker === 'string') {
    return text.includes(marker)
  }
  return typeof marker === 'function' ? marker(text) : marker.test(text)
}
