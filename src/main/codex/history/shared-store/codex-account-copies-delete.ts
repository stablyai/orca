import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { rolloutTwinPath } from '../rollouts/codex-rollout-compressed-twin'
import { originalHoldsCopy } from './codex-account-copy-content'
import {
  keptKey,
  readKeptCopies,
  writeKeptCopies,
  type KeptCopies
} from './codex-account-copies-kept'
import { emptyTally, type CopiesTally, type KeptReason } from './codex-account-copies-tally'
import { busyOnWindows, linkBack } from './codex-account-copies-trash'
import {
  fileKey,
  sameVolumeAs,
  lstatOrNull,
  onlyOwnerWrites,
  safeToRemove,
  type ComparedCopy,
  type TrashedCopy
} from './codex-account-copy-checks'

// Sync file calls on purpose: this runs on the copies cleanup's own worker thread.

type PutBackReason = KeptReason | 'deferred' | 'stuckVolumeType'

/** Links each copy back, counting why; one whose place is taken stays for a later launch. */
export function putBack(
  accountHome: string,
  copies: { copy: TrashedCopy; reason: PutBackReason }[],
  tally: CopiesTally
): void {
  for (const { copy, reason } of copies) {
    try {
      if (linkBack(accountHome, copy.trashed, copy.from)) {
        tally.restored += 1
        tally[reason] += 1
        continue
      }
      tally.error += 1
    } catch (error) {
      tally[busyOnWindows(error) ? 'open' : 'error'] += 1
    }
  }
}

// Copies found to differ, noted once per home when its batches are done, not once per batch.
const keptThisRun = new Map<string, KeptCopies>()

/** Adds the home's newly differing copies to its kept-copies record, in one write. */
export function saveKeptCopies(accountHome: string): void {
  const noted = keptThisRun.get(accountHome)
  keptThisRun.delete(accountHome)
  if (noted) {
    const record = readKeptCopies(accountHome)
    writeKeptCopies(accountHome, { ...record, differs: { ...record.differs, ...noted } })
  }
}

function compareOne(
  accountHome: string,
  storeHome: string,
  copy: TrashedCopy,
  read: { bytes: number }
): { reason: PutBackReason; key?: string } | ComparedCopy {
  const stats = lstatOrNull(copy.trashed)
  if (!stats?.isFile()) {
    return { reason: 'error' }
  }
  if (stats.nlink !== 1n) {
    return { reason: 'linked' }
  }
  // Another user could write it, unseen by any open check.
  if (!onlyOwnerWrites(stats)) {
    return { reason: 'open' }
  }
  if (!safeToRemove(accountHome, copy.trashed, stats)) {
    return { reason: 'error' }
  }
  const original = lstatOrNull(copy.original)
  // Checked afresh for each original, right before its compare, never from a cache: behind a link
  // or on another volume since the listing, it isn't covered by ~/.codex's volume check.
  if (original && !sameVolumeAs(storeHome, copy.original, original)) {
    return { reason: 'stuckVolumeType' }
  }
  if (!original?.isFile()) {
    // Codex compressed it meanwhile: a plain copy is never judged against a `.zst`.
    return {
      reason: lstatOrNull(rolloutTwinPath(copy.original))?.isFile()
        ? 'compressed'
        : 'missing_original'
    }
  }
  read.bytes += 2 * Number(stats.size)
  const result = originalHoldsCopy(copy.trashed, stats, copy.original, original)
  const copyAfter = lstatOrNull(copy.trashed)
  const originalAfter = lstatOrNull(copy.original)
  if (
    result === 'changed' ||
    !copyAfter ||
    !originalAfter ||
    fileKey(copyAfter) !== fileKey(stats) ||
    fileKey(originalAfter) !== fileKey(original)
  ) {
    return { reason: 'changed' }
  }
  if (result === 'differs') {
    return { reason: 'differs', key: fileKey(original) }
  }
  return { ...copy, copyKey: fileKey(stats), originalKey: fileKey(original) }
}

/**
 * With no lock held, compares each trashed copy whole with its original through handles bound to
 * what lstat saw, then checks both keys again. Passing copies are returned for the open check;
 * the rest go back, and one with bytes ~/.codex lacks is noted so later launches skip it.
 */
export function compareTrashedCopies(
  accountHome: string,
  storeHome: string,
  copies: TrashedCopy[],
  deadline: number
): { passed: ComparedCopy[]; tally: CopiesTally; bytesRead: number } {
  const tally = emptyTally()
  const passed: ComparedCopy[] = []
  const back: { copy: TrashedCopy; reason: PutBackReason }[] = []
  const differs: { copy: TrashedCopy; originalKey: string }[] = []
  const read = { bytes: 0 }
  for (const copy of copies) {
    let outcome: ReturnType<typeof compareOne>
    try {
      outcome =
        Date.now() > deadline
          ? { reason: 'deferred' }
          : compareOne(accountHome, storeHome, copy, read)
    } catch {
      outcome = { reason: 'error' }
    }
    if ('copyKey' in outcome) {
      passed.push(outcome)
      continue
    }
    back.push({ copy, reason: outcome.reason })
    if (outcome.key) {
      differs.push({ copy, originalKey: outcome.key })
    }
  }
  putBack(accountHome, back, tally)
  for (const { copy, originalKey } of differs) {
    const there = lstatOrNull(join(accountHome, ...copy.from.split('/')))
    if (there) {
      const noted = keptThisRun.get(accountHome) ?? {}
      noted[copy.from] = keptKey(fileKey(there), copy.original, originalKey)
      keptThisRun.set(accountHome, noted)
    }
  }
  return { passed, tally, bytesRead: read.bytes }
}

/**
 * The last step: deletes each compared copy the open and ACL checks then cleared, only if it and
 * its original still have the keys the compare saw; everything else goes back.
 */
export function finishTrashedCopies(
  accountHome: string,
  remove: ComparedCopy[],
  back: TrashedCopy[],
  backAs: 'open' | 'busy'
): CopiesTally {
  const tally = emptyTally()
  const failed: { copy: TrashedCopy; reason: PutBackReason }[] = back.map((copy) => ({
    copy,
    reason: backAs
  }))
  for (const copy of remove) {
    try {
      const stats = lstatOrNull(copy.trashed)
      const original = lstatOrNull(copy.original)
      if (
        !stats ||
        fileKey(stats) !== copy.copyKey ||
        !original ||
        fileKey(original) !== copy.originalKey ||
        !safeToRemove(accountHome, copy.trashed, stats)
      ) {
        failed.push({ copy, reason: 'changed' })
        continue
      }
      unlinkSync(copy.trashed)
      tally.deleted += 1
      tally.bytesReclaimed += Number(stats.size)
    } catch {
      failed.push({ copy, reason: 'error' })
    }
  }
  putBack(accountHome, failed, tally)
  return tally
}
