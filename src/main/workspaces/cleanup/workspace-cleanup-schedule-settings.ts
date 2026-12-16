import { readWorkspaceCleanupRunHistory } from './workspace-cleanup-run-history'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import {
  normalizeWorkspaceCleanupSchedule,
  type WorkspaceCleanupSchedule
} from '../../../shared/workspace-cleanup/workspace-cleanup-schedule'

export async function saveWorkspaceCleanupSchedule(
  store: RuntimeStore,
  schedule: WorkspaceCleanupSchedule
): Promise<void> {
  const normalized = normalizeWorkspaceCleanupSchedule(schedule)
  if (normalized.onlyWhenIdle && !getRuntimeDesktopSurface().isIdleForWorkspaceCleanup) {
    throw new Error('This host cannot observe desktop idle time. Turn off Only when idle.')
  }
  if (!store.updateSettingsAndFlush) {
    throw new Error('This host cannot save cleanup schedules.')
  }
  await store.updateSettingsAndFlush({ workspaceCleanupSchedule: normalized })
}

/** Empty bot-only passes have no history row, but must still consume this day's scheduled run. */
export async function recordWorkspaceCleanupScheduleFinished(
  store: RuntimeStore,
  finishedAt: number
): Promise<void> {
  try {
    await store.updateSettingsAndFlush?.({ workspaceCleanupLastFinishedAt: finishedAt })
  } catch (error) {
    console.warn('[workspace-cleanup] Could not persist schedule cursor', error)
  }
}

export async function readWorkspaceCleanupScheduleFinished(
  store: RuntimeStore,
  historyDirectory: string
): Promise<number> {
  return Math.max(
    (await readWorkspaceCleanupRunHistory(historyDirectory))[0]?.finishedAt ?? 0,
    store.getSettings().workspaceCleanupLastFinishedAt ?? 0
  )
}
