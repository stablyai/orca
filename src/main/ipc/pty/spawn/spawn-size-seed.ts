import { shouldSeedPreAttachPtySize } from '../delivery/attached-pty-size'
import { ptySizes } from '../../../pty/delivery/visibility-state'

export type PtySpawnSizeSeed = {
  cachedBeforeAttach: { cols: number; rows: number } | undefined
  /** The request was a default or a hidden placeholder, not a measured grid. */
  startGridUnmeasured: boolean
  rollback: (options?: { reattachId?: string; exitedBeforeSpawnReply?: boolean }) => void
}

/** Samples and seeds geometry only when preparation reaches this resource. */
export function seedPtySpawnSize(input: {
  sessionId: string | undefined
  sessionAppId: string | undefined
  isFreshSessionId: boolean
  requestIsUnmeasured: boolean
  startGridUnmeasured: boolean
  cols: number
  rows: number
}): PtySpawnSizeSeed {
  const key = input.sessionAppId ?? input.sessionId
  const cachedBeforeAttach = key !== undefined ? ptySizes.get(key) : undefined
  if (
    input.sessionId !== undefined &&
    shouldSeedPreAttachPtySize({
      isFreshSessionId: input.isFreshSessionId,
      hasCachedSize: cachedBeforeAttach !== undefined,
      requestIsUnmeasured: input.requestIsUnmeasured
    })
  ) {
    // Daemon output can precede the reply; the grid must exist before byte zero.
    ptySizes.set(key!, { cols: input.cols, rows: input.rows })
  }
  return {
    cachedBeforeAttach,
    startGridUnmeasured: input.startGridUnmeasured,
    rollback: (options) => {
      if (input.sessionId === undefined || key === options?.reattachId) {
        return
      }
      if (cachedBeforeAttach && !options?.exitedBeforeSpawnReply) {
        ptySizes.set(key!, cachedBeforeAttach)
      } else {
        ptySizes.delete(key!)
      }
    }
  }
}

/** Takes the acquired seed so teardown and outer failure cannot restore it twice. */
export function restoreProvisionalPtySize(
  state: { provisionalPtySize: PtySpawnSizeSeed | undefined },
  options?: Parameters<PtySpawnSizeSeed['rollback']>[0]
): void {
  const seed = state.provisionalPtySize
  state.provisionalPtySize = undefined
  seed?.rollback(options)
}
