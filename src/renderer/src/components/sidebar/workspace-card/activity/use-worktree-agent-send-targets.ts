import { useMemo } from 'react'
import { shallow } from '@/store/shallow'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useAppStoreWithHostStatusesWhen } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { deriveRunningAgentSendTargets } from '@/lib/agent-session/messaging/running-agent-targets'
import { agentSendDisabledReasonLabel } from '@/lib/agent-session/messaging/agent-send-disabled-reason-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import {
  EMPTY_SEND_TARGET_INPUTS,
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
  const targetMode = useAppStoreKey('agentSendPopoverTargetMode', (mode) =>
    mode?.worktreeId === worktreeId ? mode : null
  )
  const agentStatusEpoch = useAppStoreKeyWhen(
    targetMode !== null,
    'agentStatusEpoch',
    (value) => value,
    0
  )
  const inputs = useAppStoreWithHostStatusesWhen(
    targetMode !== null,
    (s, statuses) => selectSendTargetInputs(s, statuses, worktreeId),
    EMPTY_SEND_TARGET_INPUTS,
    shallow
  )
  return useMemo(
    () =>
      recomputeOn([languageRevision, agentStatusEpoch], () => {
        if (!targetMode) {
          return null
        }
        return new Map(
          deriveRunningAgentSendTargets(inputs, worktreeId).map((target) => [
            target.paneKey,
            targetMode.status === 'sending' && targetMode.sendingPaneKey === target.paneKey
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
    [targetMode, agentStatusEpoch, inputs, worktreeId, t, languageRevision]
  )
}
