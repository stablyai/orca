import { useMemo } from 'react'
import { useShallow, shallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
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

export function useIsWorktreePickingSendTarget(worktreeId: string, enabled = true): boolean {
  return useAppStoreKeyWhen(
    enabled,
    'agentSendPopoverTargetMode',
    (mode) => mode?.worktreeId === worktreeId,
    false
  )
}

export function useWorktreeAgentSendTargets(worktreeId: string): BranchContext['targets'] {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const control = useAppStoreFields(
    ['agentSendPopoverTargetMode', 'agentStatusEpoch'],
    useShallow((s) => selectSendTargetControlInputs(s, worktreeId))
  )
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
