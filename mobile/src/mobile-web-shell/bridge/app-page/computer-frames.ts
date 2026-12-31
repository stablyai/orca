// One WebView channel carries a bridge per computer. The document's own bridge keeps bare JSON frames, as every
// released page speaks; a computer's frame is `@<encoded host id>\n<frame>`, so routing never parses the frame.
const TAG = '@'

export type ComputerFrame = { readonly hostId: string; readonly frame: string }

export function tagComputerFrame(hostId: string, frame: string): string {
  return `${TAG}${encodeURIComponent(hostId)}\n${frame}`
}

/** An encoded id is ASCII, so its length is its bytes. */
export function computerTagBytes(hostId: string): number {
  return tagComputerFrame(hostId, '').length
}

/** Null for the document's own bare frame; `malformed` for a tag no sender writes. */
export function readComputerFrame(raw: string): ComputerFrame | 'malformed' | null {
  if (!raw.startsWith(TAG)) {
    return null
  }
  const end = raw.indexOf('\n')
  if (end <= TAG.length) {
    return 'malformed'
  }
  try {
    return { hostId: decodeURIComponent(raw.slice(TAG.length, end)), frame: raw.slice(end + 1) }
  } catch {
    return 'malformed'
  }
}
