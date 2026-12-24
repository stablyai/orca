import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { rm } from '../../../filesystem/asar-transparent-fs'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { macDaemonJitCopiesToKeep } from './macos-daemon-jit-copy'
import { isMacDaemonCopyClaimed, MAC_TERMINAL_HOST_BUNDLE } from './macos-daemon-bundle'

const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
const collectionInFlight = new Map<string, Promise<void>>()

/** Delete only after a complete lsof scan reports no users. */
export async function retireUnusedMacDaemonCopy(directory: string): Promise<void> {
  try {
    const result = await runProcess({
      program: '/usr/sbin/lsof',
      args: ['-F', 'p', '+D', directory],
      timeoutMs: 5_000,
      maxOutputBytes: 8192
    })
    // lsof may exit 1 with live users; require empty output and a complete scan before deletion.
    const unused =
      result.stdout.trim() === '' &&
      result.stderr.trim() === '' &&
      result.code === 1 &&
      !result.timedOut &&
      !result.outputTruncated
    if (!unused || isMacDaemonCopyClaimed(directory)) {
      return
    }
    // Old copies retain their original bundle name when the helper is renamed.
    const parent = join(directory, 'app.noindex')
    const bundles = await readdir(parent).catch(() => [])
    for (const bundle of bundles) {
      if (bundle !== MAC_TERMINAL_HOST_BUNDLE) {
        continue
      }
      await runProcess({
        program: LSREGISTER,
        args: ['-u', join(parent, bundle)],
        timeoutMs: 5_000,
        maxOutputBytes: 8192
      }).catch(() => {})
    }
    if (isMacDaemonCopyClaimed(directory)) {
      return
    }
    await rm(directory, { recursive: true, force: true })
  } catch {
    // Retain code when its use cannot be verified.
  }
}

async function collect(
  root: string,
  current: string,
  prefix?: string,
  protectedDirs?: ReadonlySet<string>
): Promise<void> {
  const names = await readdir(root).catch(() => [])
  const fetchedAhead = await macDaemonJitCopiesToKeep(root, getAppEnvironment().getVersion())
  for (const name of names) {
    if (prefix && !name.startsWith(prefix)) {
      continue
    }
    const directory = join(root, name)
    // Preserve current, in-flight staging dirs, and origin bundles still referenced by handed-over PTYs for TCC.
    if (
      directory !== current &&
      !protectedDirs?.has(directory) &&
      !fetchedAhead.has(directory) &&
      !name.includes(`.staging-${process.pid}-`) &&
      !name.endsWith('.lock')
    ) {
      await retireUnusedMacDaemonCopy(directory)
    }
  }
}

export type MacBundleRetirementOptions = {
  /** Skip background macOS bundle retirement when live origin copies could not be inspected. */
  skipMacBundleRetirement?: boolean
  /** macOS bundle copy directories still referenced by handed-over PTYs for TCC attribution. */
  protectedMacBundleDirs?: ReadonlySet<string>
}

/** Query a live daemon for handed-over origin bundle dirs so TCC-active copies are never retired. */
export async function resolveMacBundleRetirementOptions(
  client: {
    request: <T>(type: string, payload?: unknown, timeoutMs?: number) => Promise<T>
  } | null
): Promise<MacBundleRetirementOptions | undefined> {
  if (process.platform !== 'darwin' || !client) {
    return undefined
  }
  const listRes = await client
    .request<{ originCopyDirs?: string[] }>('listSessions', undefined, 2_000)
    .catch(() => null)
  if (listRes === null) {
    return { skipMacBundleRetirement: true }
  }
  return Array.isArray(listRes.originCopyDirs) && listRes.originCopyDirs.length > 0
    ? { protectedMacBundleDirs: new Set(listRes.originCopyDirs) }
    : undefined
}

/** Coalesce background collection across simultaneous terminal launches, scoped by copy prefix. */
export function retireOtherMacDaemonCopies(
  root: string,
  current: string,
  prefix?: string,
  protectedDirs?: ReadonlySet<string>
): Promise<void> {
  const key = `${root}\0${prefix ?? ''}`
  let pending = collectionInFlight.get(key)
  if (!pending) {
    pending = collect(root, current, prefix, protectedDirs).finally(() => {
      collectionInFlight.delete(key)
    })
    collectionInFlight.set(key, pending)
  }
  return pending
}
