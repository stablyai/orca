import { useSyncExternalStore } from 'react'
import type { BundledSkillInstallResult } from '../../../../../shared/skills/bundled/bundled-skill-plan'
import {
  summarizeBundledSkillOutcomes,
  type BundledSkillResultSummary
} from '../../../../../shared/skills/bundled/bundled-skill-summary'
import { captureSkillUpdateHost } from '@/hooks/skills/runtime/use-bundled-skill-registration'
import { notifyInstalledAgentSkillsChanged } from '@/hooks/skills/discovery/installed-agent-skill-discovery'
import {
  bundledSkillTargetKey,
  type BundledSkillTarget
} from '@/lib/skills/runtime/bundled-skill-target'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { onRuntimeEnvironmentRevisionsPublished } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { executeBundledSkillsOnTarget } from '@/runtime/skills/bundled/runtime-bundled-skills-client'
import { reportRetiredSkillResult, reportUncertainOutcome } from './skill-update-backup-warnings'
import {
  getSkillFreshnessUpdateDialogRequest,
  subscribeSkillFreshnessUpdateDialog
} from './skill-freshness-update-dialog'

export type SkillUpdateRun =
  | { state: 'idle' }
  | {
      state: 'running'
      targetKey: string
      names: string[]
      startedAt: number
      /** A silent update: it holds the target but never reports in the status bar. */
      background?: boolean
    }
  | {
      state: 'done'
      targetKey: string
      names: string[]
      finishedAt: number
      result: BundledSkillInstallResult
      summary: BundledSkillResultSummary
      needsAttention: boolean
    }
  /** The request itself failed; nothing says what reached the disk. */
  | { state: 'error'; targetKey: string; names: string[]; finishedAt: number; message: string }

type RemoteBackup = { host: string; homeDirectory: string }

type RunSlot = {
  run: SkillUpdateRun
  remoteBackup?: RemoteBackup
  isCurrent?: () => boolean
  holdsHost?: () => boolean
  successTimer: ReturnType<typeof setTimeout> | null
}

const IDLE: SkillUpdateRun = Object.freeze({ state: 'idle' })
// Why per target: a run on one host must never overwrite, or be overwritten by, another's.
const slots = new Map<string, RunSlot>()
// A saved address can return to its first machine before that machine replies.
const detached = new Set<RunSlot>()
const listeners = new Set<() => void>()
// The status bar reports the run the user started last, whichever host it ran on.
let latestForeground: RunSlot | null = null

/** How long a finished run keeps its green check in the status bar. */
export const SKILL_UPDATE_SUCCESS_LINGER_MS = 4000

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

function beginRun(target: BundledSkillTarget, names: string[], background = false): RunSlot {
  const targetKey = bundledSkillTargetKey(target)
  const previous = slots.get(targetKey)
  if (previous) {
    clearSuccessTimer(previous)
  }
  const slot: RunSlot = {
    run: {
      state: 'running',
      targetKey,
      names,
      startedAt: Date.now(),
      background
    },
    isCurrent:
      target.kind === 'environment' ? captureRuntimeTargetPairing(target).isCurrent : undefined,
    successTimer: null
  }
  slots.set(targetKey, slot)
  if (!background) {
    latestForeground = slot
  }
  emit()
  // A subscriber can replace the registration before the request starts.
  if (slots.get(targetKey) === slot) {
    slot.holdsHost = captureSkillUpdateHost(target)
  }
  return slot
}

function removeRun(key: string, slot: RunSlot): void {
  clearSuccessTimer(slot)
  slots.delete(key)
  if (latestForeground === slot && !detached.has(slot)) {
    latestForeground = null
  }
  emit()
}

function reportRetiredRun({ remoteBackup, run }: RunSlot): void {
  if (!remoteBackup) {
    return
  }
  if (run.state === 'done') {
    reportRetiredSkillResult(run.result, remoteBackup.host)
  } else if (run.state === 'error') {
    reportUncertainOutcome(remoteBackup.host, remoteBackup.homeDirectory)
  }
}

function retireStaleRun(key: string, slot: RunSlot): boolean {
  if (!slot.isCurrent || slot.isCurrent()) {
    return false
  }
  if (slot.run.state === 'running' && slot.holdsHost) {
    if (slot.holdsHost()) {
      return false
    }
    detached.add(slot)
  }
  removeRun(key, slot)
  reportRetiredRun(slot)
  return true
}

onRuntimeEnvironmentRevisionsPublished(() => {
  for (const [key, slot] of slots) {
    retireStaleRun(key, slot)
  }
  for (const slot of detached) {
    const { run } = slot
    if (run.state === 'running' && !slots.has(run.targetKey) && slot.holdsHost?.()) {
      detached.delete(slot)
      slots.set(run.targetKey, slot)
      emit()
    }
  }
})

function isSuccess(run: SkillUpdateRun): boolean {
  return run.state === 'done' && run.summary.ok && !run.needsAttention
}

function clearSuccessTimer(slot: RunSlot): void {
  if (slot.successTimer) {
    clearTimeout(slot.successTimer)
    slot.successTimer = null
  }
}

/** Let visible success linger briefly; keep problems until acknowledged, and let an open dialog own acknowledgment. */
function scheduleSuccessLinger(targetKey: string): void {
  const slot = slots.get(targetKey)
  if (!slot) {
    return
  }
  clearSuccessTimer(slot)
  if (!isSuccess(slot.run) || getSkillFreshnessUpdateDialogRequest()) {
    return
  }
  slot.successTimer = setTimeout(() => {
    slot.successTimer = null
    acknowledgeSkillUpdateRun(targetKey)
  }, SKILL_UPDATE_SUCCESS_LINGER_MS)
}

// Opening the dialog on a lingering success hands ownership back to it.
subscribeSkillFreshnessUpdateDialog(() => {
  for (const targetKey of slots.keys()) {
    scheduleSuccessLinger(targetKey)
  }
})

export function subscribeSkillUpdateRun(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getSkillUpdateRun(targetKey: string | null): SkillUpdateRun {
  return (targetKey && slots.get(targetKey)?.run) || IDLE
}

export function useSkillUpdateRun(targetKey: string | null): SkillUpdateRun {
  const read = (): SkillUpdateRun => getSkillUpdateRun(targetKey)
  return useSyncExternalStore(subscribeSkillUpdateRun, read, read)
}

/** The status bar's run: the user's latest foreground run; silent updates never show. */
export function getLatestSkillUpdateRun(): SkillUpdateRun {
  const run = latestForeground?.run
  return run && run.state !== 'idle' && slots.get(run.targetKey) === latestForeground ? run : IDLE
}

export function useLatestSkillUpdateRun(): SkillUpdateRun {
  const read = getLatestSkillUpdateRun
  return useSyncExternalStore(subscribeSkillUpdateRun, read, read)
}

/** Executes the plan the user reviewed on `target`, identified by its digest. */
export async function startSkillUpdateRun(request: {
  target: BundledSkillTarget
  names: string[]
  planDigest: string
  force: string[]
  /** A late reply still belongs to the server the user reviewed. */
  remoteBackup?: RemoteBackup
}): Promise<void> {
  const { target, names } = request
  const targetKey = bundledSkillTargetKey(target)
  if (getSkillUpdateRun(targetKey).state === 'running') {
    return
  }
  const slot = beginRun(target, names)
  if (slots.get(targetKey) !== slot) {
    return
  }
  slot.run = await executeBundledSkillsOnTarget(
    target,
    request.planDigest,
    { force: request.force },
    () => {
      slot.remoteBackup = request.remoteBackup
    }
  ).then(
    (result): SkillUpdateRun => {
      const summary = summarizeBundledSkillOutcomes(result)
      return {
        state: 'done',
        targetKey,
        names,
        finishedAt: Date.now(),
        result,
        summary,
        needsAttention: summary.skills.some((skill) => skill.text === 'Needs attention')
      }
    },
    (error: unknown): SkillUpdateRun => ({
      state: 'error',
      targetKey,
      names,
      finishedAt: Date.now(),
      message: readIpcErrorDetail(error) ?? String(error)
    })
  )
  if (slots.get(targetKey) !== slot) {
    detached.delete(slot)
    if (latestForeground === slot) {
      latestForeground = null
    }
    reportRetiredRun(slot)
  } else if (!slot.holdsHost || !retireStaleRun(targetKey, slot)) {
    scheduleSuccessLinger(targetKey)
    emit()
  }
  // A run of any outcome may have changed the disk, so every skills surface re-reads it.
  notifyInstalledAgentSkillsChanged()
}

/**
 * Runs a silent update under the target's single-run ownership, so a manual update cannot
 * interleave with it and the dialog shows busy. Returns null without running while the target is busy or holds an unacknowledged result.
 */
export async function runAutomaticSkillUpdate<T>(
  target: BundledSkillTarget,
  names: string[],
  run: () => Promise<T>
): Promise<{ value: T } | null> {
  const targetKey = bundledSkillTargetKey(target)
  if (slots.has(targetKey)) {
    return null
  }
  const slot = beginRun(target, names, true)
  try {
    return slots.get(targetKey) === slot ? { value: await run() } : null
  } finally {
    detached.delete(slot)
    if (slots.get(targetKey) === slot) {
      removeRun(targetKey, slot)
    }
  }
}

export function acknowledgeSkillUpdateRun(targetKey: string): void {
  const slot = slots.get(targetKey)
  if (!slot || slot.run.state === 'running') {
    return
  }
  removeRun(targetKey, slot)
}

export function acknowledgeLatestSkillUpdateRun(): void {
  const run = getLatestSkillUpdateRun()
  if (run.state !== 'idle') {
    acknowledgeSkillUpdateRun(run.targetKey)
  }
}

/** @internal - tests need a clean module between cases. */
export function _resetSkillUpdateRunStore(): void {
  for (const slot of slots.values()) {
    clearSuccessTimer(slot)
  }
  slots.clear()
  detached.clear()
  listeners.clear()
  latestForeground = null
}
