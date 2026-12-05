// Removes runtime releases launches no longer resolve to, once nothing running uses them.

import { randomUUID } from 'node:crypto'
import { lstat, readdir, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { readReleaseReceipt } from './managed-runtime-release'
import { preRecordingRelease, runtimeReleasesUse } from './managed-runtime-release-liveness'
import {
  releaseRootIsHostLocal,
  scanReleaseProcesses
} from './managed-runtime-release-process-scan'
import { settleRuntimeReleaseUserRecords } from './managed-runtime-release-users'

/** Exclusive writer only: keep must match launch resolution, and releases a live process uses stay. */
export async function reclaimRuntimeReleases(
  root: string,
  keep: readonly string[]
): Promise<string[]> {
  const names = await restoreRetiredReleases(
    root,
    await readdir(root).catch((error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? [] : Promise.reject(error)
    )
  )
  // A release present before Orca recorded its users may still hold an older Orca's terminals and
  // chats, until the machine restarts.
  const preRecording = await preRecordingRelease(dirname(root))
  const stays = (name: string) => keep.includes(name) || preRecording(`${basename(root)}/${name}`)
  // Releases that stay anyway only shed records of processes that exited, without reading identity.
  await runtimeReleasesUse(
    names.filter(stays).map((name) => join(root, name)),
    { identity: false }
  )
  const candidates = names.filter((name) => !stays(name))
  if (candidates.length === 0) {
    return []
  }
  // A live terminal or chat may still run a release launches no longer resolve to.
  await settleRuntimeReleaseUserRecords()
  const use = await runtimeReleasesUse(
    candidates.map((name) => join(root, name)),
    { identity: true }
  )
  const unused = candidates.filter((_, index) => use[index] === 'unused')
  if (unused.length === 0 || !(await releaseRootIsHostLocal(root))) {
    return []
  }
  // Records can be missing or late, so look for processes running from the releases too.
  const real = await realpath(root)
  const spellings = (name: string) => [...new Set([join(root, name), join(real, name)])]
  const fileNames = new Set(
    (
      await Promise.all(
        unused.map(async (name) => (await readReleaseReceipt(join(root, name)))?.fileNames ?? [])
      )
    ).flat()
  )
  const running = await scanReleaseProcesses(unused.flatMap(spellings), fileNames)
  if (running === null) {
    return []
  }
  // Renamed away first, so nothing new launches from a release during the final check; Windows
  // refuses while one of its executables runs.
  const retired: { name: string; to: string }[] = []
  for (const name of unused) {
    if (spellings(name).some((path) => running.has(path))) {
      continue
    }
    const to = `${RETIRED}${randomUUID()}`
    await rename(join(root, name), join(root, to)).then(
      () => retired.push({ name, to }),
      () => undefined
    )
  }
  if (retired.length === 0) {
    return []
  }
  await settleRuntimeReleaseUserRecords()
  const recorded = await runtimeReleasesUse(
    retired.map(({ to }) => join(root, to)),
    { identity: true }
  )
  // Some systems report a renamed executable by its old path, so check both names.
  const both = ({ name, to }: { name: string; to: string }) => [
    ...spellings(name),
    ...spellings(to)
  ]
  const still = await scanReleaseProcesses(retired.flatMap(both), fileNames)
  const results = await Promise.allSettled(
    retired.map(async (release, index) => {
      if (
        recorded[index] === 'unused' &&
        still !== null &&
        !both(release).some((path) => still.has(path))
      ) {
        // Renamed once more so a delete cut short is never mistaken for a release to restore.
        const doomed = join(root, `.deleting-${randomUUID()}`)
        await rename(join(root, release.to), doomed)
        await rm(doomed, { recursive: true, force: true })
      } else if (!(await lstat(join(root, release.name)).catch(() => null))) {
        await rename(join(root, release.to), join(root, release.name))
      }
    })
  )
  return retired.filter((_, index) => results[index]?.status === 'rejected').map(({ name }) => name)
}

const RETIRED = '.retired-'

/**
 * Puts back releases a crash or a failed rename left retired, under the version their receipt
 * names, so a terminal whose PATH names one finds it again; this pass then judges them as usual.
 */
async function restoreRetiredReleases(root: string, names: string[]): Promise<string[]> {
  const present = new Set(names)
  for (const name of names.filter((entry) => entry.startsWith(RETIRED))) {
    const version = (await readReleaseReceipt(join(root, name)))?.version
    if (version && !version.startsWith('.') && !/[\\/]/.test(version) && !present.has(version)) {
      await rename(join(root, name), join(root, version)).then(
        () => {
          present.delete(name)
          present.add(version)
        },
        () => undefined
      )
    }
  }
  return [...present]
}
