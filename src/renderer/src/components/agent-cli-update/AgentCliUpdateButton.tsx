import { useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentDetectionTarget } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { agentCliUpdateHostTarget } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import { useAgentCliUpdate } from './use-agent-cli-update'
import { AgentCliUpdateFailedChip } from './AgentCliUpdateFailedChip'

// WSL distros and direct SSH hosts aren't checked; Orca's own server there would run the update.
function updateHostKey(target: AgentDetectionTarget): string | null {
  return target.kind === 'runtime'
    ? target.environmentId
    : target.kind === 'local' && !target.contextKey
      ? ''
      : null
}

/** Settings' Update for the user's own CLI on `target`; renders nothing while it is current. */
export function AgentCliUpdateButton({
  detectionTarget,
  agent
}: {
  detectionTarget: AgentDetectionTarget
  agent: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const hostKey = updateHostKey(detectionTarget)
  const target = useMemo(
    () => (hostKey === null ? null : agentCliUpdateHostTarget(hostKey)),
    [hostKey]
  )
  const { update, run, start, openFailure, canStart, check } = useAgentCliUpdate(target, agent)
  const checkAgentCliUpdates = useAppStore((s) => s.checkAgentCliUpdates)
  const [checking, setChecking] = useState(false)
  // Opening Settings on a host counts as using it; the host answers from its cache.
  useEffect(() => {
    if (target) {
      void checkAgentCliUpdates(target)
    }
  }, [checkAgentCliUpdates, target])
  if (run?.phase === 'failed') {
    return (
      <span className="flex items-center gap-1.5">
        <AgentCliUpdateFailedChip onOpen={() => openFailure()} />
        {check ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={checking}
            aria-busy={checking}
            onClick={() => {
              setChecking(true)
              void check().finally(() => setChecking(false))
            }}
          >
            {checking ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : null}
            {t('agentCliUpdate.check', 'Check')}
          </Button>
        ) : canStart ? (
          <Button type="button" variant="outline" size="xs" onClick={() => void start()}>
            {t('agentCliUpdate.tryAgain', 'Try again')}
          </Button>
        ) : null}
      </span>
    )
  }
  if (!update?.runnable) {
    return null
  }
  const running = run?.phase === 'running' || run?.phase === 'queued'
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={!canStart}
          onClick={() => void start()}
        >
          {running ? <Loader2 className="animate-spin" /> : null}
          {running
            ? t('agentCliUpdate.updating', 'Updating…')
            : t('agentCliUpdate.update', 'Update')}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t('agentCliUpdate.versions', '{{installed}} → {{latest}}', {
          installed: update.installedVersion,
          latest: update.latestVersion
        })}
      </TooltipContent>
    </Tooltip>
  )
}
