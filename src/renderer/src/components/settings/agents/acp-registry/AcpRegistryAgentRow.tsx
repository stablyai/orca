// One ACP Registry listing: what it is, where it runs, and Install/Update/Remove on this host.

import { useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  acpRegistryCatalogStatus,
  type AcpRegistryCatalogAgent
} from '../../../../../../shared/agent-launch/custom-acp/acp-registry-agent-catalog'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../../../ui/button'
import { SettingsBadge } from '../../form-controls/SettingsFormControls'
import { CustomAcpAgentHealthPanel } from '../custom-acp/CustomAcpAgentHealthPanel'
import { acpRegistryOperationRunning } from './use-acp-registry-catalog'

type Translate = ReturnType<typeof useTranslate>

function statusLabel(agent: AcpRegistryCatalogAgent, t: Translate): string {
  switch (acpRegistryCatalogStatus(agent)) {
    case 'installed':
      return t('settings.agents.acpRegistry.status.installed', 'Installed')
    case 'update-available':
      return t('settings.agents.acpRegistry.status.updateAvailable', 'Update available')
    case 'not-installed':
      return t('settings.agents.acpRegistry.status.notInstalled', 'Not installed')
    case 'unavailable':
      return t('settings.agents.acpRegistry.status.unavailable', 'Not available for this host')
  }
}

function unavailableReason(agent: AcpRegistryCatalogAgent, t: Translate): string | null {
  switch (agent.host) {
    case 'installable':
      return null
    case 'unsupported-build':
      return t(
        'settings.agents.acpRegistry.unsupportedBuild',
        'Its build for this host comes in a form Orca can’t unpack yet.'
      )
    case 'package-runner':
      return t(
        'settings.agents.acpRegistry.packageRunner',
        'Published as an npx or uvx package only. Add it under Custom ACP agents with the command its README gives.'
      )
    case 'no-build':
      return t('settings.agents.acpRegistry.noBuild', 'No build for this host’s platform.')
  }
}

function operationLabel(agent: AcpRegistryCatalogAgent, t: Translate): string | null {
  const operation = agent.operation
  if (!operation) {
    return null
  }
  switch (operation.phase) {
    case 'downloading':
      return operation.totalBytes
        ? t('settings.agents.acpRegistry.downloadingPercent', 'Downloading… {{value0}}%', {
            value0: Math.floor((operation.downloadedBytes / operation.totalBytes) * 100)
          })
        : t('settings.agents.acpRegistry.downloading', 'Downloading…')
    case 'extracting':
      return t('settings.agents.acpRegistry.extracting', 'Unpacking…')
    case 'verifying':
      return t('settings.agents.acpRegistry.verifying', 'Verifying…')
    case 'removing':
      return t('settings.agents.acpRegistry.removing', 'Removing…')
    case 'failed':
      return operation.error ?? t('settings.agents.acpRegistry.failed', 'It didn’t finish.')
    case 'succeeded':
    case 'cancelled':
      return null
  }
}

export function AcpRegistryAgentRow({
  agent,
  target,
  hostTarget,
  onInstall,
  onRemove
}: {
  agent: AcpRegistryCatalogAgent
  target: RuntimeClientTarget
  hostTarget: string | null
  onInstall: () => void
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [healthOpen, setHealthOpen] = useState(false)
  const status = acpRegistryCatalogStatus(agent)
  const running = acpRegistryOperationRunning(agent)
  const progress = operationLabel(agent, t)
  const reason = status === 'unavailable' ? unavailableReason(agent, t) : null
  const link = agent.repository ?? agent.website
  return (
    <div data-settings-row="" className="space-y-2 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium">{agent.name}</span>
            <span className="font-mono text-xs text-muted-foreground">{agent.version}</span>
            <SettingsBadge
              tone={status === 'installed' || status === 'update-available' ? 'accent' : 'muted'}
            >
              {statusLabel(agent, t)}
            </SettingsBadge>
          </div>
          {agent.description ? (
            <p className="line-clamp-2 text-xs text-muted-foreground">{agent.description}</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {agent.authors?.length ? <span>{agent.authors.join(', ')}</span> : null}
            {link ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline"
                onClick={(event) => void openAppHttpLink(link, { event })}
              >
                {new URL(link).host + new URL(link).pathname.replace(/\/$/, '')}
                <ExternalLink className="size-3" />
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-1 pt-0.5">
            {agent.platforms.map((platform) => (
              <span
                key={platform}
                className={cn(
                  'rounded border px-1 font-mono text-3xs',
                  platform === hostTarget
                    ? 'border-foreground/30 text-foreground'
                    : 'border-border/50 text-muted-foreground'
                )}
              >
                {platform}
              </span>
            ))}
          </div>
          {reason ? <p className="text-xs text-muted-foreground">{reason}</p> : null}
          {progress ? (
            <p
              className={cn(
                'text-xs',
                agent.operation?.phase === 'failed' ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              {progress}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {agent.installed ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-expanded={healthOpen}
              onClick={() => setHealthOpen((open) => !open)}
            >
              {t('settings.agents.acpRegistry.health', 'Health')}
            </Button>
          ) : null}
          {agent.installed ? (
            <Button type="button" variant="ghost" size="xs" disabled={running} onClick={onRemove}>
              {t('settings.agents.acpRegistry.remove', 'Remove')}
            </Button>
          ) : null}
          {status === 'not-installed' || status === 'update-available' ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={running}
              onClick={onInstall}
            >
              {running ? <Loader2 className="animate-spin" /> : null}
              {status === 'update-available'
                ? t('settings.agents.acpRegistry.update', 'Update')
                : t('settings.agents.acpRegistry.install', 'Install')}
            </Button>
          ) : null}
        </div>
      </div>
      {healthOpen && agent.installed ? (
        <CustomAcpAgentHealthPanel target={target} agent={agent.installed.agent} />
      ) : null}
    </div>
  )
}
