import { useState } from 'react'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentHookTarget } from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { tuiAgentDisplayName } from '../../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { formatAgentProductName } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { SettingsGroup, SettingsGroupNestedRows } from '../../section-layout/SettingsGroup'
import {
  getHostSettingUpdateFailedMessage,
  useSettingsHostLabel
} from '../../host-scope/use-host-setting'
import {
  useLocalAgentHookRows,
  type AgentHookDecision,
  type AgentHookRowsSource
} from './agent-hook-rows-sources'
import { useHostAgentHookRows } from './host-agent-hook-rows-source'

function hookAgentDisplayName(agent: AgentHookTarget): string {
  return agent === 'claude'
    ? formatAgentProductName(agent)
    : (tuiAgentDisplayName(agent) ?? formatAgentProductName(agent))
}

/** This computer's rows: its own CLIs and configs. */
export function AgentHookConsentRows(): React.JSX.Element | null {
  return <AgentHookRowList source={useLocalAgentHookRows()} />
}

/** A paired host's rows; Install and Remove change hooks on that host, not this computer. */
export function HostAgentHookConsentRows({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element | null {
  const pairing = useAppStateValue((state) => {
    const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
    return environment ? (environment.pairingRevision ?? environment.createdAt) : null
  })
  // A re-paired host is another machine: its rows start over and calls are fenced to it.
  return pairing === null ? null : (
    <PairedHostAgentHookRows
      key={`${environmentId}:${pairing}`}
      environmentId={environmentId}
      pairingRevision={pairing}
    />
  )
}

function PairedHostAgentHookRows({
  environmentId,
  pairingRevision
}: {
  environmentId: string
  pairingRevision: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel({ kind: 'environment', environmentId })
  const hostUnavailable = useRuntimeHostStatusSelector(environmentId, (entry) => {
    const connection = runtimeHostConnectionStateForEntry(entry)
    return connection === 'disconnected' || connection === 'reconnecting'
  })
  const source = useHostAgentHookRows(
    environmentId,
    pairingRevision,
    getHostSettingUpdateFailedMessage(hostLabel, t)
  )
  return (
    <AgentHookRowList
      source={source}
      hostUnavailable={hostUnavailable}
      title={t('agentHookConsent.settings.hostTitle', 'Agent status hooks on {{host}}', {
        host: hostLabel
      })}
      description={
        hostUnavailable
          ? t('agentHookConsent.settings.hostUnavailable', 'Host unavailable')
          : t(
              'agentHookConsent.settings.hostDescription',
              'Install and Remove change the agent settings on {{host}}, not on this computer.',
              { host: hostLabel }
            )
      }
    />
  )
}

/** One row per detected agent Orca has hooks for: installed or not, with Install or Remove. */
export function AgentHookRowList({
  source,
  title,
  description,
  hostUnavailable = false
}: {
  source: AgentHookRowsSource
  hostUnavailable?: boolean
  /** Set for a paired host, whose rows stand in their own group. */
  title?: string
  description?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const { agents, onDisk, isWslRemovalUnavailable, consent, statuses, refresh } = source
  const [busy, setBusy] = useState<{ agent: AgentHookTarget; decision: AgentHookDecision } | null>(
    null
  )
  if (!agents || agents.length === 0) {
    return null
  }

  const change = async (agent: AgentHookTarget, decision: AgentHookDecision): Promise<void> => {
    setBusy({ agent, decision })
    const failure = await source.decide(agent, decision)
    setBusy(null)
    if (failure !== null) {
      const label = hookAgentDisplayName(agent)
      toast.error(
        decision === 'granted'
          ? t('agentHookConsent.failed', 'Couldn’t install hooks for {{agent}}', { agent: label })
          : t('agentHookConsent.removeFailed', 'Couldn’t remove hooks for {{agent}}', {
              agent: label
            }),
        { description: failure || undefined }
      )
    }
  }

  const rows = (
    <SettingsGroupNestedRows flush className="@container">
      {agents.map((agent) => {
        const status = statuses?.find((entry) => entry.agent === agent)
        // Disk is the truth: a failed removal still shows Installed with Remove.
        const present = status?.managedHooksPresent === true
        const approved = !present && consent?.[agent] === 'granted'
        // Only inside WSL: the relay adds its hooks there, which this computer's files can't show.
        const inWsl = onDisk !== null && !onDisk.includes(agent)
        // Codex writes its hooks on its own next start rather than at Install.
        const pending = approved && agent === 'codex' && !inWsl
        // Approval counts as on even before the agent has installed its hooks.
        const installed = present || approved
        // An unreadable config is unknown, not absent: offer a re-read instead of Install.
        const unreadable = !present && status?.state === 'error'
        const wslRemovalUnavailable =
          Boolean(status) && installed && !unreadable && isWslRemovalUnavailable?.(agent) === true
        const wslRemovalMessage = wslRemovalUnavailable
          ? t(
              'agentHookConsent.settings.removeWslUnavailable',
              'Remove isn’t available for WSL yet'
            )
          : null
        const progress =
          busy?.agent === agent
            ? busy.decision === 'granted'
              ? t('agentHookConsent.settings.installing', 'Installing…')
              : t('agentHookConsent.settings.removing', 'Removing…')
            : null
        return (
          // Narrow panes stack the status under the name and wrap the button; one line needs 22rem.
          <div
            key={agent}
            className="flex min-h-9 flex-wrap items-center gap-x-2.5 gap-y-1.5 py-1.5 text-[13px]"
          >
            <div className="flex min-w-28 flex-1 flex-col gap-0.5 @[22rem]:flex-row @[22rem]:items-center @[22rem]:gap-2.5">
              <span className="flex min-w-0 items-center gap-2.5 @[22rem]:shrink-0">
                <AgentTypeIcon agentType={agent} size={14} />
                <span className="min-w-0 truncate @[22rem]:w-32">
                  {hookAgentDisplayName(agent)}
                </span>
              </span>
              <span
                className="min-w-0 pl-6 text-xs text-muted-foreground @[22rem]:flex-1 @[22rem]:truncate @[22rem]:pl-0"
                title={
                  wslRemovalMessage ??
                  ((unreadable ? status?.detail : inWsl ? '' : status?.configPath) || undefined)
                }
              >
                {progress
                  ? progress
                  : (wslRemovalMessage ??
                    (!status
                      ? t('agentHookConsent.settings.checking', 'Checking…')
                      : unreadable
                        ? t('agentHookConsent.settings.unreadable', 'Couldn’t read its settings')
                        : present
                          ? t('agentHookConsent.settings.installed', 'Installed')
                          : approved && inWsl
                            ? t('agentHookConsent.settings.inWsl', 'Approved, added inside WSL')
                            : pending
                              ? t('agentHookConsent.settings.pending', 'Added when it next starts')
                              : approved
                                ? t('agentHookConsent.settings.approved', 'Approved, not added yet')
                                : t('agentHookConsent.settings.notInstalled', 'Not installed')))}
              </span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="w-16 shrink-0"
              disabled={
                hostUnavailable || busy !== null || !status || (installed && wslRemovalUnavailable)
              }
              onClick={
                unreadable ? refresh : () => void change(agent, installed ? 'declined' : 'granted')
              }
            >
              {progress ? (
                <Loader2
                  role="img"
                  aria-label={progress}
                  className="animate-spin motion-reduce:animate-none"
                />
              ) : unreadable ? (
                t('agentHookConsent.settings.retry', 'Retry')
              ) : installed ? (
                t('agentHookConsent.settings.remove', 'Remove')
              ) : (
                t('agentHookConsent.install', 'Install')
              )}
            </Button>
          </div>
        )
      })}
    </SettingsGroupNestedRows>
  )
  return title ? (
    <SettingsGroup title={title} description={description}>
      {rows}
    </SettingsGroup>
  ) : (
    rows
  )
}
