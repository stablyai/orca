import {
  isNodeDistMirrorAttempt,
  type NodeDistMirrorAttempt
} from '#shared/node-runtime/node-dist-mirror'

/** Which mirror a setup blocked on Node had tried; null when something else failed. Reads names through wrapped causes, so callers don't load the download code. */
export function nodeDownloadBlockedMirror(
  failure: unknown,
  depth = 0
): NodeDistMirrorAttempt | null {
  if (!(failure instanceof Error)) {
    return null
  }
  if (failure.name === 'NodeRuntimeUnreachableError') {
    const mirror = 'mirror' in failure ? failure.mirror : undefined
    return isNodeDistMirrorAttempt(mirror) ? mirror : 'tried'
  }
  return depth < 4 ? nodeDownloadBlockedMirror(failure.cause, depth + 1) : null
}
