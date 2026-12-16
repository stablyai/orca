import { disposeArchivedTemporaryWorktree } from './native-chat-temporary-linked-checkout'
import { readTemporaryCheckoutHolds } from './native-chat-temporary-archive-status'
import {
  inspectTemporaryCheckoutForArchive,
  temporaryCheckoutUnchanged,
  type TemporaryCheckoutSnapshot
} from './native-chat-temporary-checkout-inspection'
import { randomUUID } from 'node:crypto'
import { lstat, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { temporaryGitCheckouts } from './native-chat-temporary-checkouts.ts'
import { temporaryScanBudget, parkTemporaryEntry } from './native-chat-temporary-entry-state.ts'
import { finishTemporaryPark, restoreTemporaryPark } from './native-chat-temporary-park-records.ts'
import {
  archiveTemporaryCheckout,
  openTemporaryCheckoutArchive
} from './native-chat-temporary-checkout-archive.ts'
import { durableTemporaryArchiveFile } from './native-chat-temporary-archive-files.ts'
import { temporaryGitDependents } from './native-chat-temporary-dependency-graph.ts'
import { chatTemporaryRoot, ownedByOrca } from './native-chat-temporary-folder.ts'
import type { ChatTemporaryBudgetOptions } from './native-chat-temporary-budget.ts'

export type TemporaryCheckoutHold = {
  path: string
  originalPath: string
  reason: string
  kind?: 'registration'
  administrativePath?: string
}

export async function reclaimTemporaryCheckouts(
  stateDirectory: string,
  key: string,
  options: ChatTemporaryBudgetOptions
): Promise<{ paths: string[]; records: string[]; held: TemporaryCheckoutHold[]; failed: number }> {
  const root = chatTemporaryRoot(stateDirectory)
  const folder = join(root, key)
  const result: {
    paths: string[]
    records: string[]
    held: TemporaryCheckoutHold[]
    failed: number
  } = { paths: [], records: [], held: [], failed: 0 }
  const stopped = () => options.signal?.aborted === true || options.isStopped?.() === true
  const selecting = () => stopped() || options.stopSelecting?.() === true
  const cursor = options.cursor?.clones?.get(key) ?? { pending: [], ready: [] }
  options.cursor?.clones?.set(key, cursor)
  const checkouts: string[] = []
  try {
    for await (const path of temporaryGitCheckouts(
      folder,
      temporaryScanBudget(stopped, options.signal, options.onIncomplete),
      cursor
    )) {
      checkouts.push(path)
      if (checkouts.length >= 128) {
        break
      }
    }
  } catch {
    options.onIncomplete?.()
  }
  if (!checkouts.length || stopped()) {
    return result
  }
  const candidates: string[] = []
  for (const path of checkouts) {
    if (stopped()) {
      return result
    }
    try {
      // Skip new copies before the host-wide dependency census. Archive inspection checks every file again.
      const marker = await lstat(join(path, '.git'))
      if (
        Math.max(marker.mtimeMs, marker.ctimeMs) >
        (options.now ?? Date.now()) - (options.generatedIdleMs ?? 60 * 60_000)
      ) {
        continue
      }
      if ((await options.canRemoveCheckout?.(key, path, path)) !== true) {
        throw new Error('Checkout is active or its activity cannot be verified')
      }
      candidates.push(path)
    } catch (error) {
      result.held.push({
        path,
        originalPath: path,
        reason: error instanceof Error ? error.message : String(error)
      })
      options.onCheckoutHeld?.(path, error)
    }
  }
  if (stopped()) {
    return result
  }
  const roots = [
    ...new Set([
      root,
      ...(options.dependencyRoots ?? [
        root,
        join(stateDirectory, 'chat-scratch'),
        join(homedir(), 'Developer'),
        join(homedir(), 'orca', 'workspaces')
      ])
    ])
  ]
  const dependents = candidates.length
    ? await temporaryGitDependents(roots, candidates, undefined, options.signal)
    : new Set<string>()
  const archive = options.apply
    ? await openTemporaryCheckoutArchive(
        stateDirectory,
        key,
        options.runGit,
        options.publishedRepositories
      )
    : null
  const git =
    archive?.git ??
    (await import('./native-chat-temporary-archive-git.ts')).temporaryArchiveGit(options.runGit)
  const parked: {
    original: string
    parked: string
    record: string
    snapshot: TemporaryCheckoutSnapshot
  }[] = []
  let attempted = 0
  try {
    for (let index = 0; index < candidates.length; index++) {
      const path = candidates[index]
      if ((selecting() && attempted > 0) || stopped() || parked.length >= 8) {
        cursor.pending.push(...candidates.slice(index))
        options.onIncomplete?.()
        break
      }
      try {
        if (dependents.has(path)) {
          throw new Error('Retained checkout depends on these Git objects')
        }
        if ((await options.canRemoveCheckout?.(key, path, path)) !== true) {
          throw new Error('Checkout is active or its activity cannot be verified')
        }
        const snapshot = await inspectTemporaryCheckoutForArchive(
          path,
          folder,
          options.now ?? Date.now(),
          options.generatedIdleMs ?? 60 * 60_000,
          git,
          stopped
        )
        if (
          snapshot.administrativeFiles &&
          (await options.canRemoveCheckout?.(key, snapshot.gitDirectory, snapshot.gitDirectory)) !==
            true
        ) {
          throw new Error('Linked Git administration is active or unverified')
        }
        attempted++
        if (!archive) {
          result.paths.push(path)
          continue
        }
        options.onCheckoutArchiveStarted?.(path)
        const saved = await archiveTemporaryCheckout(
          path,
          snapshot,
          archive,
          options.minimumFreeBytes ?? 40 * 1024 ** 3,
          stopped
        )
        const allowed = async (currentPath = path): Promise<boolean> => {
          archive.assertLocked()
          return (
            !stopped() &&
            (await ownedByOrca(folder, key)) &&
            (await options.canRemoveCheckout?.(key, path, currentPath)) === true &&
            (await temporaryCheckoutUnchanged(currentPath, saved.snapshot, stopped))
          )
        }
        const target = await parkTemporaryEntry(
          root,
          path,
          Infinity,
          temporaryScanBudget(stopped, options.signal, options.onIncomplete),
          allowed,
          { retainGit: false }
        )
        if (!target) {
          throw new Error('Checkout changed before deletion; verified archive retained')
        }
        parked.push({
          original: path,
          parked: target,
          record: saved.recordPath,
          snapshot: saved.snapshot
        })
      } catch (error) {
        result.held.push({
          path,
          originalPath: path,
          reason: error instanceof Error ? error.message : String(error)
        })
        options.onCheckoutHeld?.(path, error)
      }
    }
    if (parked.length && archive) {
      const currentDependents = await temporaryGitDependents(
        roots,
        parked.map((entry) => entry.original),
        new Map(parked.map((entry) => [entry.original, entry.parked])),
        options.signal
      )
      for (const entry of parked) {
        archive.assertLocked()
        if (
          stopped() ||
          currentDependents.has(entry.original) ||
          (await options.canRemoveCheckout?.(key, entry.original, entry.parked)) !== true ||
          !(await temporaryCheckoutUnchanged(entry.parked, entry.snapshot, stopped))
        ) {
          await restoreTemporaryPark(entry.parked, entry.original)
          result.held.push({
            path: entry.original,
            originalPath: entry.original,
            reason: 'Activity or Git dependencies changed after parking'
          })
          continue
        }
        await rm(entry.parked, { recursive: true, force: false })
        await finishTemporaryPark(entry.parked)
        try {
          await disposeArchivedTemporaryWorktree(entry.original, entry.snapshot, options.signal)
        } catch (error) {
          result.failed++
          result.held.push({
            path: entry.original,
            originalPath: entry.original,
            reason: `Worktree registration retained at ${entry.snapshot.gitDirectory}: ${String(error)}`,
            kind: 'registration',
            administrativePath: entry.snapshot.gitDirectory
          })
          options.onCheckoutHeld?.(entry.original, error)
        }
        result.paths.push(entry.original)
        result.records.push(entry.record)
        options.onCheckoutReclaimed?.(entry.original, entry.record)
      }
    }
    if (archive) {
      const temporary = join(archive.directory, `held-${randomUUID()}.json`)
      const previous = await readTemporaryCheckoutHolds(stateDirectory)
      const held = new Map([...previous, ...result.held].map((entry) => [entry.path, entry]))
      for (const removed of result.paths) {
        if (held.get(removed)?.kind !== 'registration') {
          held.delete(removed)
        }
      }
      await durableTemporaryArchiveFile(
        temporary,
        JSON.stringify(
          [...held.values()]
            .filter((entry) =>
              entry.path.startsWith(folder + (process.platform === 'win32' ? '\\' : '/'))
            )
            .slice(0, 1000)
        )
      )
      await rename(temporary, join(archive.directory, 'held.json'))
    }
    return result
  } catch (error) {
    for (const entry of parked) {
      if (await lstat(entry.parked).catch(() => null)) {
        await restoreTemporaryPark(entry.parked, entry.original)
      }
    }
    throw error
  } finally {
    await archive?.release()
  }
}
