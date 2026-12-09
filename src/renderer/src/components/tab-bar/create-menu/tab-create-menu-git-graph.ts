import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  gitGraphSupport,
  gitGraphUpdateMessage,
  probeGitGraphSupport,
  useGitGraphScope
} from '@/lib/source-control/graph/git-graph-tab'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'

export type TabCreateMenuGitGraphState =
  | { visible: false; disabled: false; disabledTooltip: undefined }
  | { visible: true; disabled: boolean; disabledTooltip: string | undefined }

export function resolveTabCreateMenuGitGraphState({
  hasScope,
  support,
  terminalOnly,
  floatingPanel,
  updateMessage
}: {
  hasScope: boolean
  support: boolean | null
  terminalOnly: boolean
  floatingPanel: boolean
  updateMessage?: () => string
}): TabCreateMenuGitGraphState {
  if (terminalOnly || floatingPanel || !hasScope) {
    return { visible: false, disabled: false, disabledTooltip: undefined }
  }
  if (support === true) {
    return { visible: true, disabled: false, disabledTooltip: undefined }
  }
  return {
    visible: true,
    disabled: true,
    disabledTooltip: support === false ? updateMessage?.() : undefined
  }
}

export function useTabCreateMenuGitGraph({
  worktreeId,
  enabled,
  terminalOnly,
  floatingPanel
}: {
  worktreeId: string
  enabled: boolean
  terminalOnly: boolean
  floatingPanel: boolean
}): TabCreateMenuGitGraphState {
  const t = useTranslate()
  const active = enabled && !terminalOnly && !floatingPanel
  const scope = useGitGraphScope(active ? worktreeId : '')
  const environmentId = scope?.target.kind === 'environment' ? scope.target.environmentId : null
  const isRemoteEnvironment = environmentId !== null
  const owner = scope ? JSON.stringify([worktreeId, scope.route]) : null
  const hostStatus = useRuntimeHostStatusSelector(environmentId, (entry) => entry)
  const [probed, setProbed] = useState<{ owner: string; support: boolean | null }>()

  useEffect(() => {
    if (!active || !owner || !isRemoteEnvironment) {
      return
    }
    let current = true
    void probeGitGraphSupport(worktreeId)
      .then((value) => {
        if (current) {
          setProbed({ owner, support: value })
        }
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [active, hostStatus, isRemoteEnvironment, owner, worktreeId])

  const support =
    !active || !scope || !owner
      ? null
      : probed?.owner === owner
        ? probed.support
        : gitGraphSupport(worktreeId)

  return resolveTabCreateMenuGitGraphState({
    hasScope: Boolean(active && scope),
    support,
    terminalOnly,
    floatingPanel,
    updateMessage: () => gitGraphUpdateMessage(worktreeId, t)
  })
}
