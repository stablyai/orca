import { toast } from 'sonner'
import { track } from '@/diagnostics/telemetry/telemetry'
import { translate } from '@/i18n/i18n'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store/index'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { TaskSourcesExitAction } from './onboarding-flow-state'
import { onboardingPermissionSettingsUpdate } from './use-onboarding-flow-persistence'
import type { STEPS } from './use-onboarding-flow-types'
import { savedYoloPermissions } from './use-onboarding-yolo-permissions'
import { buildWindowsTerminalSnapshotPayload } from './windows-terminal-onboarding-telemetry'

export type TrackTaskSourcesSnapshot = (
  exitAction: TaskSourcesExitAction,
  durationMs: number,
  advancedVia: 'button' | 'keyboard'
) => void

export function executionHostIdFor(worktreeId: string | null) {
  return worktreeId ? getExecutionHostIdForWorktree(useAppStore.getState(), worktreeId) : undefined
}

export function notifyProgressNotSaved(err: unknown): void {
  toast.error(
    translate(
      'auto.components.onboarding.use.onboarding.flow.52acfbef51',
      'Could not save progress'
    ),
    {
      description: readIpcErrorDetail(err) ?? String(err)
    }
  )
}

/** Setting up later saves an opt-out, but never grants more access than was saved. */
export function permissionOptOutUpdate(
  settings: GlobalSettings | null,
  yoloPermissions: boolean,
  yoloPermissionsChosen: { readonly current: boolean }
): Partial<GlobalSettings> {
  return settings && !yoloPermissions && savedYoloPermissions(settings)
    ? onboardingPermissionSettingsUpdate(settings, yoloPermissions, yoloPermissionsChosen.current)
    : {}
}

export function trackStepSkipped({
  step,
  settings,
  durationMs,
  trackTaskSourcesSnapshot
}: {
  step: (typeof STEPS)[number]
  settings: GlobalSettings | null
  durationMs: number
  trackTaskSourcesSnapshot: TrackTaskSourcesSnapshot
}): void {
  track('onboarding_step_skipped', {
    step: step.stepNumber,
    value_kind: step.valueKind,
    duration_ms: durationMs,
    advanced_via: 'button'
  })
  if (step.id === 'integrations') {
    trackTaskSourcesSnapshot('skip_to_project_setup', durationMs, 'button')
  }
  if (step.id === 'windows_terminal') {
    track(
      'onboarding_windows_terminal_snapshot',
      buildWindowsTerminalSnapshotPayload({
        settings,
        exitAction: 'skip_to_project_setup',
        durationMs,
        advancedVia: 'button'
      })
    )
  }
}
