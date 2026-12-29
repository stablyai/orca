import { lstat, readdir, rename, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { rm } from '../../../filesystem/asar-transparent-fs'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { macDaemonJitCopiesToKeep } from './macos-daemon-jit-copy'
import { isDeadOwner } from './macos-bundle-publish-lock'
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

const isRealDirectory = (path: string): Promise<boolean> =>
  lstat(path).then(
    (entry) => entry.isDirectory(),
    () => false
  )

/** A publisher that crashed after replacing a damaged copy leaves that copy in its lock. */
async function retireCopiesOfDeadPublishers(lockDir: string): Promise<void> {
  if (!(await isRealDirectory(lockDir))) {
    return
  }
  for (const owner of (await readdir(lockDir).catch((): string[] => [])).filter(isDeadOwner)) {
    if (!(await isRealDirectory(join(lockDir, owner)))) {
      continue
    }
    // Moved out first, so the folder lsof checks is the one removed. If it stays, for example because
    // it is in use, the next collection finds it under this name.
    const moved = `${lockDir}.${owner}.unused`
    try {
      await rename(join(lockDir, owner), moved)
    } catch {
      continue
    }
    await retireUnusedMacDaemonCopy(moved)
    await rmdir(lockDir).catch(() => {})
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
    if (name.endsWith('.lock')) {
      await retireCopiesOfDeadPublishers(directory)
      continue
    }
    // Preserve current, in-flight staging dirs, and origin bundles still referenced by handed-over PTYs for TCC.
    if (
      directory !== current &&
      !protectedDirs?.has(directory) &&
      !fetchedAhead.has(directory) &&
      !name.includes(`.staging-${process.pid}-`)
    ) {
      await retireUnusedMacDaemonCopy(directory)
    }
  }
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
