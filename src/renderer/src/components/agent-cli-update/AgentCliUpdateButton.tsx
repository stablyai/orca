import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentDetectionTarget } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { agentCliUpdateHostTarget } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import {
  agentCliManualUpdate,
  type AgentCliManualUpdate,
  type AgentCliUpdate
} from '../../../../shared/agent-launch/installation/agent-cli-update'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { copyAgentCliUpdateCommand } from '../status-bar/updates/AgentCliUpdateList'
import { useAgentCliUpdate } from './use-agent-cli-update'
import { AgentCliUpdateFailedChip } from './AgentCliUpdateFailedChip'
import { appStoreActions } from '@/store/actions'

const COPIED_RESET_MS = 2400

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
  const { update, run, start, openFailure } = useAgentCliUpdate(target, agent)
  const checkAgentCliUpdates = appStoreActions.checkAgentCliUpdates
  // Opening Settings on a host counts as using it; the host answers from its cache.
  useEffect(() => {
    if (target) {
      void checkAgentCliUpdates(target)
    }
  }, [checkAgentCliUpdates, target])
  if (!update) {
    return null
  }
  const manual = agentCliManualUpdate(update)
  if (manual) {
    return <AgentCliManualUpdateHint update={update} manual={manual} />
  }
  if (run?.phase === 'failed') {
    return (
      <span className="flex items-center gap-1.5">
        <AgentCliUpdateFailedChip onOpen={() => openFailure()} />
        <Button type="button" variant="outline" size="xs" onClick={() => void start()}>
          {t('agentCliUpdate.tryAgain', 'Try again')}
        </Button>
      </span>
    )
  }
  const running = run?.phase === 'running' || run?.phase === 'queued'
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={running}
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

/** An update Orca can't run: copies its command, opens its update page, or says why neither applies. */
function AgentCliManualUpdateHint({
  update,
  manual
}: {
  update: AgentCliUpdate
  manual: AgentCliManualUpdate
}): React.JSX.Element {
  const t = useTranslate()
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null)
  const copyTimer = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current)
      }
    },
    []
  )
  const label = t('agentCliUpdate.updateAvailable', 'Update available')
  const copied = 'command' in manual && copiedCommand === manual.command
  const versions = t('agentCliUpdate.versions', '{{installed}} → {{latest}}', {
    installed: update.installedVersion,
    latest: update.latestVersion
  })
  if ('message' in manual) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant="compactMuted" tabIndex={0}>
            {label}
          </Badge>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          <div>{versions}</div>
          <div>{manual.message}</div>
        </TooltipContent>
      </Tooltip>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={(event) => {
            if ('url' in manual) {
              openAppHttpLink(manual.url, { event })
              return
            }
            void copyAgentCliUpdateCommand(manual.command, t, { announce: false }).then((ok) => {
              if (!ok) {
                return
              }
              setCopiedCommand(manual.command)
              if (copyTimer.current !== null) {
                window.clearTimeout(copyTimer.current)
              }
              copyTimer.current = window.setTimeout(() => setCopiedCommand(null), COPIED_RESET_MS)
            })
          }}
        >
          {copied ? <Check className="text-status-success" /> : null}
          {copied ? t('agentCliUpdate.copied', 'Copied') : label}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        <div>{versions}</div>
        {'url' in manual ? null : <div className="font-mono">{manual.command}</div>}
      </TooltipContent>
    </Tooltip>
  )
}
