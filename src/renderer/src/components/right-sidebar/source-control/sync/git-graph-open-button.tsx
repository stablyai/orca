import { useCallback, useEffect, useRef, useState } from 'react'
import { GitGraph } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSourceControlState } from '../panel/worktree-scope'
import { useAppStateValueWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  gitGraphScope,
  gitGraphSupport,
  gitGraphUpdateMessage,
  openGitGraph,
  probeGitGraphSupport
} from '@/lib/source-control/graph/git-graph-tab'
import { toSourceControlRowOpenEvent, type SourceControlRowOpenEvent } from '../listing/split-open'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export type GitGraphSupport = {
  /** Whether this worktree's host can open Git Graph: null while the first probe runs or when disabled. */
  support: boolean | null
  /** 当前宿主的能力探测是否已有结论，供面板在图谱不可挂载时回收图谱选择。 */
  settled?: boolean
  /** Probes again, e.g. when a control that was hidden while unsupported is shown. */
  recheck: () => void
}

export function useGitGraphSupport(
  worktreeId: string,
  enabled = true,
  executionHostId?: ExecutionHostId
): GitGraphSupport {
  // Hidden section bodies stop these subscriptions; a primitive key keeps unrelated writes from rendering.
  const owner = useSourceControlState((state) =>
    JSON.stringify([
      worktreeId,
      executionHostId ?? null,
      gitGraphScope(worktreeId, state, executionHostId)?.route
    ])
  )
  const status = useAppStateValueWithHostStatuses((state, statuses) => {
    const environmentId = gitGraphScope(worktreeId, state, executionHostId)?.route
      .runtimeEnvironmentId
    return environmentId ? runtimeHostStatusEntry(statuses, environmentId) : undefined
  })
  const [probe, setProbe] = useState<{
    owner: string
    support: boolean | null
    settled: boolean
  }>()
  const [recheckCount, setRecheckCount] = useState(0)
  const recheck = useCallback(() => setRecheckCount((count) => count + 1), [])
  useEffect(() => {
    if (!enabled) {
      setProbe(undefined)
      return
    }
    let current = true
    const cached = gitGraphSupport(worktreeId, executionHostId)
    setProbe({ owner, support: cached, settled: false })
    void probeGitGraphSupport(worktreeId, executionHostId)
      .then((value) => {
        if (current) {
          setProbe({ owner, support: value, settled: true })
        }
      })
      .catch(() => {
        if (current) {
          setProbe({ owner, support: cached, settled: true })
        }
      })
    return () => {
      current = false
    }
  }, [enabled, executionHostId, worktreeId, owner, status, recheckCount])
  const ownedProbe = enabled && probe?.owner === owner ? probe : undefined
  return {
    support: ownedProbe?.support ?? null,
    settled: ownedProbe?.settled ?? false,
    recheck
  }
}

export function GitGraphOpenButton({
  worktreeId,
  support: { support, recheck },
  executionHostId,
  onOpen
}: {
  worktreeId: string
  /** From `useGitGraphSupport`, owned by the panel so the scope menu shares one probe. */
  support: GitGraphSupport
  executionHostId?: ExecutionHostId
  onOpen?: (event: SourceControlRowOpenEvent) => void
}) {
  const t = useTranslate()
  // The toolbar hides this button while the filter is open; when it returns unsupported, the host may have updated since.
  const recheckedOnMount = useRef(false)
  useEffect(() => {
    if (recheckedOnMount.current) {
      return
    }
    recheckedOnMount.current = true
    if (support === false) {
      recheck()
    }
  }, [support, recheck])
  const label = t('auto.components.right.sidebar.SourceControl.gitGraphButton', 'Graph')
  const disabled = support !== true
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="@max-[280px]/worktree-card:w-6 aria-disabled:cursor-default"
          aria-disabled={disabled || undefined}
          aria-label={label}
          data-testid="source-control-git-graph-button"
          onClick={(event) => {
            if (disabled) {
              event.preventDefault()
              return
            }
            if (onOpen) {
              onOpen(toSourceControlRowOpenEvent(event))
              return
            }
            if (executionHostId) {
              void openGitGraph(worktreeId, undefined, undefined, executionHostId)
              return
            }
            void openGitGraph(worktreeId)
          }}
        >
          <GitGraph className="size-3.5" />
          <span className="@max-[280px]/worktree-card:hidden">{label}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {support === false ? gitGraphUpdateMessage(worktreeId, t, executionHostId) : label}
      </TooltipContent>
    </Tooltip>
  )
}
