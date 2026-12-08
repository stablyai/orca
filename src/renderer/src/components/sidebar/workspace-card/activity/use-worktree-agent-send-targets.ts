import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { shallow } from 'zustand/shallow'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { deriveRunningAgentSendTargets } from '@/lib/agent-session/messaging/running-agent-targets'
import { agentSendDisabledReasonLabel } from '@/lib/agent-session/messaging/agent-send-disabled-reason-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  selectSendTargetControlInputs,
  selectSendTargetInputs
} from './worktree-card-send-target-inputs'
import type { BranchContext } from './worktree-agent-branch-context'

const noopUnsubscribe = (): void => {}
const subscribeToNothing = (): (() => void) => noopUnsubscribe
const getFalse = (): boolean => false
const subscribeAppStore = (listener: () => void): (() => void) => useAppStore.subscribe(listener)
const getAppStoreState = (): AppState => useAppStore.getState()

export function useIsWorktreePickingSendTarget(worktreeId: string, enabled = true): boolean {
  const getSnapshot = useCallback(
    () => getAppStoreState().agentSendPopoverTargetMode?.worktreeId === worktreeId,
    [worktreeId]
  )
  return useSyncExternalStore(
    enabled ? subscribeAppStore : subscribeToNothing,
    enabled ? getSnapshot : getFalse,
    enabled ? getSnapshot : getFalse
  )
}

export function useWorktreeAgentSendTargets(worktreeId: string): BranchContext['targets'] {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const control = useAppStore(useShallow((s) => selectSendTargetControlInputs(s, worktreeId)))
  const inputs = useAppStoreWithHostStatuses(
    (s, statuses) => selectSendTargetInputs(s, statuses, worktreeId),
    shallow
  )
  return useMemo(
    () =>
      recomputeOn([languageRevision], () => {
        if (!control.targetMode) {
          return null
        }
        return new Map(
          deriveRunningAgentSendTargets(inputs, worktreeId).map((target) => [
            target.paneKey,
            control.targetMode?.status === 'sending' &&
            control.targetMode.sendingPaneKey === target.paneKey
              ? {
                  status: 'sending' as const,
                  disabledReason: t(
                    'auto.components.sidebar.WorktreeCardAgents.sendingTarget',
                    'Sending...'
                  )
                }
              : {
                  status: target.status,
                  ...(target.disabledReason
                    ? { disabledReason: agentSendDisabledReasonLabel(target.disabledReason) }
                    : {})
                }
          ])
        )
      }),
    [control, inputs, worktreeId, t, languageRevision]
  )
}
