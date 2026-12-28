import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import * as macBundle from './macos-daemon-bundle'
import { retireUnusedMacDaemonCopy } from './macos-daemon-bundle-retirement'
import { macDaemonJitCopiesToKeep, recordMacDaemonNodeStandby } from './macos-daemon-jit-copy'

/** Past a usual Bun start, which then needs no Node copy. */
const NODE_STANDBY_DELAY_MS = 2_500

type EntryFileName = Parameters<typeof macBundle.materializeMacDaemonBundle>[2]

export type NodeDaemonStandby = {
  /** Resolves to Node's copy once ready, or null; the Node launch reports any failure itself. */
  settled: () => Promise<macBundle.MacDaemonBundle | null>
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
    copying = macBundle.materializeMacDaemonBundle(root, stop, entryFileName).catch(() => null)
  }, NODE_STANDBY_DELAY_MS)
  return {
    settled: async () => {
      clearTimeout(timer)
      return copying
    },
    discard: async () => {
      clearTimeout(timer)
      discarded.abort()
      const bundle = await copying
      if (bundle) {
        macBundle.releaseMacDaemonCopy(bundle.directory)
        const keep = await macDaemonJitCopiesToKeep(root, getAppEnvironment().getVersion())
        if (keep.has(bundle.directory)) {
          return
        }
        await retireUnusedMacDaemonCopy(bundle.directory)
      }
    }
  }
}

/** Codesign can take half a minute on Intel, so a Bun daemon that fails must find Node's copy checked. */
export async function prepareNodeStandbyCopy(
  root: string,
  version: string,
  signal: AbortSignal
): Promise<void> {
  const { directory } = await macBundle.materializeMacDaemonBundle(root, signal)
  await recordMacDaemonNodeStandby(directory, version)
}
