import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { recordBunAotFallback } from '../../../runtime/bun-aot-runtime-health'
import * as macBundle from './macos-daemon-bundle'
import { retireUnusedMacDaemonCopy } from './macos-daemon-bundle-retirement'

const BUN_COPY_TIMEOUT_MS = 60_000
/** Past a usual Bun start, which then needs no Node copy. */
const NODE_STANDBY_DELAY_MS = 2_500
const CHECKED_KEY_FILE = 'checked-against'

type EntryFileName = Parameters<typeof macBundle.materializeMacDaemonBundle>[2]

/** Names the installed binary a copy was checked against, without running codesign at launch. */
async function installedBunDaemonKey(): Promise<string> {
  const { ino, size, mtimeMs } = await stat(macBundle.installedBunDaemonExecutable())
  return `${ino}-${size}-${mtimeMs}`
}

/** A copy of this app's Bun daemon that already passed its checks, or null; costs a few file reads. */
export async function findReadyBunDaemonBundle(
  root: string
): Promise<macBundle.MacDaemonBundle | null> {
  try {
    const [key, names] = await Promise.all([installedBunDaemonKey(), readdir(root)])
    for (const name of names) {
      const directory = join(root, name)
      const checkedKey = await readFile(join(directory, CHECKED_KEY_FILE), 'utf8').catch(() => null)
      if (checkedKey === key) {
        return await macBundle.claimReadyMacDaemonCopy(directory, 'bun-jit')
      }
    }
  } catch {
    // Without a readable copy this launch uses Node.
  }
  return null
}

/** Copies, verifies and self-checks the Bun daemon for a later start; no terminal waits for this. */
export async function prepareBunDaemonBundle(root: string): Promise<void> {
  if (await findReadyBunDaemonBundle(root)) {
    return
  }
  try {
    const key = await installedBunDaemonKey()
    const bundle = await macBundle.materializeMacDaemonBundle(
      root,
      AbortSignal.timeout(BUN_COPY_TIMEOUT_MS),
      'daemon-entry.js',
      'bun-jit'
    )
    // An update may have replaced the installed app meanwhile.
    if ((await installedBunDaemonKey()) === key) {
      await writeFile(join(bundle.directory, CHECKED_KEY_FILE), key, { mode: 0o600 })
    }
  } catch (error) {
    console.warn('[daemon] Could not prepare the macOS Bun terminal host', error)
    if (error instanceof macBundle.MacDaemonSelfCheckError) {
      recordBunAotFallback('jit_daemon', 'launchd_self-check')
    }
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
