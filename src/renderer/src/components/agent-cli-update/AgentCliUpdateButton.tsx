import { useEffect, useMemo } from 'react'
import { Check, ExternalLink, Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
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
  agent,
  label,
  size = 'xs'
}: {
  detectionTarget: AgentDetectionTarget
  agent: string
  /** Says what it updates where no name stands beside it. */
  label?: string
  size?: 'xs' | 'toolbar'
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
    <AgentCliVersionsTooltip update={update}>
      <Button
        type="button"
        variant="outline"
        size={size}
        disabled={running}
        onClick={() => void start()}
      >
        {running ? <Loader2 className="animate-spin" /> : null}
        {running
          ? t('agentCliUpdate.updating', 'Updating…')
          : (label ?? t('agentCliUpdate.update', 'Update'))}
      </Button>
    </AgentCliVersionsTooltip>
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
  const label = t('agentCliUpdate.updateAvailable', 'Update available')
  if ('message' in manual) {
    return (
      <AgentCliVersionsTooltip update={update} detail={<div>{manual.message}</div>}>
        <Badge variant="compactMuted" tabIndex={0}>
          {label}
        </Badge>
      </AgentCliVersionsTooltip>
    )
  }
  if ('url' in manual) {
    return <AgentCliOpenUpdateButton update={update} url={manual.url} label={label} />
  }
  return <AgentCliCopyUpdateButton update={update} command={manual.command} label={label} />
}

function AgentCliOpenUpdateButton({
  update,
  url,
  label
}: {
  update: AgentCliUpdate
  url: string
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <AgentCliVersionsTooltip update={update}>
      <Button
        type="button"
        variant="outline"
        size="xs"
        aria-label={t('statusBar.attention.actionFor', '{{action}}, {{name}}', {
          action: t('agentCliUpdate.openInstructions', 'Open update instructions'),
          name: label
        })}
        onClick={(event) => openAppHttpLink(url, { event })}
      >
        <ExternalLink />
        {label}
      </Button>
    </AgentCliVersionsTooltip>
  )
}

function AgentCliCopyUpdateButton({
  update,
  command,
  label
}: {
  update: AgentCliUpdate
  command: string
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  const { copyText, status } = useClipboardTextCopyFeedback(command, {
    writeText: (text) => copyAgentCliUpdateCommand(text, t, { announce: false })
  })
  const copiedLabel = status === 'copied' ? t('agentCliUpdate.copied', 'Copied') : null
  return (
    <AgentCliVersionsTooltip update={update} detail={<div className="font-mono">{command}</div>}>
      <Button
        type="button"
        variant="outline"
        size="xs"
        aria-label={t('statusBar.attention.actionFor', '{{action}}, {{name}}', {
          action: copiedLabel ?? t('agentCliUpdate.copyCommand', 'Copy'),
          name: label
        })}
        onClick={() => void copyText()}
      >
        {copiedLabel ? <Check className="text-status-success" /> : null}
        {copiedLabel ?? label}
      </Button>
    </AgentCliVersionsTooltip>
  )
}

function AgentCliVersionsTooltip({
  update,
  detail,
  children
}: {
  update: AgentCliUpdate
  detail?: React.ReactNode
  children: React.ReactElement
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} wrap="normal" className="max-w-xs wrap-anywhere">
        <div>
          {t('agentCliUpdate.versions', '{{installed}} → {{latest}}', {
            installed: update.installedVersion,
            latest: update.latestVersion
          })}
        </div>
        {detail}
      </TooltipContent>
    </Tooltip>
  )
}
