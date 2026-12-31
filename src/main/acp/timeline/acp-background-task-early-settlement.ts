import {
  canReplaceBackgroundTaskState,
  isSettledBackgroundTaskState
} from '#shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import type { AcpBackgroundTaskUpdate } from '../acp-dialects/acp-dialect'

export type PendingEarlySettlement = {
  update: AcpBackgroundTaskUpdate
  thread: string | undefined
}

export const EARLY_SETTLEMENT_BOUNDS = {
  maxEntries: 64,
  maxBytes: 128 * 1024,
  sizeOf: ({ update, thread = '' }: PendingEarlySettlement, key: string): number =>
    Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(update)) + Buffer.byteLength(thread)
}

export function mergePendingEarlyUpdate(
  prior: AcpBackgroundTaskUpdate,
  next: AcpBackgroundTaskUpdate
): AcpBackgroundTaskUpdate {
  if (prior.state !== next.state && !canReplaceBackgroundTaskState(prior.state, next.state)) {
    return prior
  }
  const keepPriorSettledAt = prior.state !== 'unverifiable' && prior.settledAt !== undefined
  return {
    ...prior,
    ...next,
    ...(prior.startedAt !== undefined ? { startedAt: prior.startedAt } : {}),
    ...(keepPriorSettledAt ? { settledAt: prior.settledAt } : {}),
    ...(next.summary ? { summary: next.summary } : prior.summary ? { summary: prior.summary } : {}),
    ...(next.error ? { error: next.error } : prior.error ? { error: prior.error } : {}),
    ...(next.outputFile
      ? { outputFile: next.outputFile }
      : prior.outputFile
        ? { outputFile: prior.outputFile }
        : {})
  }
}

export function buildTranslatedTaskBlock(
  update: AcpBackgroundTaskUpdate,
  taskId: string,
  previous: NativeChatBackgroundTaskBlock | undefined,
  expiredLabel: string | undefined,
  wasRunning: boolean
): NativeChatBackgroundTaskBlock {
  const {
    fallbackLabel,
    fallbackKind,
    knownOnly: _knownOnly,
    wakePinned,
    pid: _pid,
    ...fields
  } = update
  const settled = isSettledBackgroundTaskState(update.state)
  const keepOrigin =
    !settled && wakePinned === true && wasRunning && previous?.parentToolUseId !== undefined
  const keepStartedAt = !settled && wasRunning && previous?.startedAt !== undefined
  const keepSettledAt =
    settled &&
    previous !== undefined &&
    isSettledBackgroundTaskState(previous.state) &&
    previous.state !== 'unverifiable' &&
    previous.settledAt !== undefined
  return {
    type: 'background-task',
    ...previous,
    ...fields,
    taskId,
    ...(keepOrigin ? { parentToolUseId: previous.parentToolUseId } : {}),
    ...(keepStartedAt ? { startedAt: previous.startedAt } : {}),
    ...(keepSettledAt ? { settledAt: previous.settledAt } : {}),
    kind: update.kind ?? previous?.kind ?? fallbackKind ?? 'unknown',
    label: update.label ?? previous?.label ?? expiredLabel ?? fallbackLabel ?? taskId,
    state: update.state
  }
}

export function applyEarlySettlementToLaunchBlock(
  launchBlock: NativeChatBackgroundTaskBlock,
  early: AcpBackgroundTaskUpdate
): NativeChatBackgroundTaskBlock {
  const {
    fallbackLabel: _fallbackLabel,
    fallbackKind: _fallbackKind,
    knownOnly: _knownOnly,
    wakePinned: _wakePinned,
    pid: _pid,
    startedAt: earlyStartedAt,
    label: earlyLabel,
    kind: earlyKind,
    ...earlyFields
  } = early
  return {
    ...launchBlock,
    ...earlyFields,
    taskId: launchBlock.taskId,
    ...(launchBlock.parentToolUseId !== undefined
      ? { parentToolUseId: launchBlock.parentToolUseId }
      : {}),
    ...(earlyStartedAt !== undefined
      ? { startedAt: earlyStartedAt }
      : launchBlock.startedAt !== undefined
        ? { startedAt: launchBlock.startedAt }
        : {}),
    kind: launchBlock.kind !== 'unknown' ? launchBlock.kind : (earlyKind ?? launchBlock.kind),
    label:
      launchBlock.label !== launchBlock.taskId
        ? launchBlock.label
        : (earlyLabel ?? launchBlock.label),
    state: early.state
  }
}
