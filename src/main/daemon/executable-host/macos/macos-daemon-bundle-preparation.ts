import { recordBunAotFallback } from '../../../runtime/bun-aot-runtime-health'
import * as macBundle from './macos-daemon-bundle'
import { retireUnusedMacDaemonCopy } from './macos-daemon-bundle-retirement'

const BUN_COPY_TIMEOUT_MS = 60_000
/** Past a usual copy, whose verification a second one would slow. */
const NODE_STANDBY_DELAY_MS = 2_500

type EntryFileName = Parameters<typeof macBundle.materializeMacDaemonBundle>[2]

/** `signal` ends only the wait: on a slow Mac the copy still finishes, ready for the next launch. */
export async function prepareBunDaemonBundle(
  root: string,
  signal: AbortSignal
): Promise<macBundle.MacDaemonBundle> {
  signal.throwIfAborted()
  const copying = macBundle.materializeMacDaemonBundle(
    root,
    AbortSignal.timeout(BUN_COPY_TIMEOUT_MS),
    'daemon-entry.js',
    'bun-jit'
  )
  copying.catch((error: unknown) => {
    if (error instanceof macBundle.MacDaemonSelfCheckError) {
      recordBunAotFallback('jit_daemon', 'launchd_self-check')
    }
  })
  const waiting = Promise.withResolvers<never>()
  const stopWaiting = (): void => waiting.reject(signal.reason)
  signal.addEventListener('abort', stopWaiting, { once: true })
  try {
    return await Promise.race([copying, waiting.promise])
  } finally {
    signal.removeEventListener('abort', stopWaiting)
  }
}

export type NodeDaemonStandby = {
  /** Resolves once Node's copy is ready or failed; the Node launch reports any failure itself. */
  settled: () => Promise<void>
  discard: () => Promise<void>
}

/** Copies the Node helper beside a Bun launch that is not quick, so falling back does not start cold. */
export function startNodeDaemonStandby(
  root: string,
  entryFileName: EntryFileName,
  prepareByMs: number,
  signal: AbortSignal | undefined
): NodeDaemonStandby {
  const discarded = new AbortController()
  const expired = AbortSignal.timeout(Math.max(0, prepareByMs - Date.now()))
  const stop = AbortSignal.any([discarded.signal, expired, ...(signal ? [signal] : [])])
  let copying: Promise<macBundle.MacDaemonBundle | null> | null = null
  const timer = setTimeout(() => {
    copying = macBundle
      .materializeMacDaemonBundle(root, stop, entryFileName, 'node')
      .catch(() => null)
  }, NODE_STANDBY_DELAY_MS)
  return {
    settled: async () => {
      clearTimeout(timer)
      await copying
    },
    discard: async () => {
      clearTimeout(timer)
      discarded.abort()
      const bundle = await copying
      if (bundle) {
        macBundle.releaseMacDaemonCopy(bundle.directory)
        await retireUnusedMacDaemonCopy(bundle.directory)
      }
    }
  }
}
