import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import {
  readHostDetectedAgents,
  readThisComputerDetectedAgents
} from '@/components/agent-hook-consent/agent-hook-consent-inventory'
import { Button } from '@/components/ui/button'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  isAgentHookInstallFailure,
  isAgentHookTarget,
  readAgentHookConsent
} from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { formatAgentProductName } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { onAgentHookStatusesChanged } from '@/components/agent-hook-consent/agent-hook-status-events'
import { SettingsGroupNestedRows } from '../../section-layout/SettingsGroup'

/** One row per detected agent Orca has hooks for: installed or not, with Install or Remove. */
export function AgentHookConsentRows(): React.JSX.Element | null {
  const t = useTranslate()
  // Select the stored record (a stable reference); the merged list is derived from it.
  const detectedByContext = useAppStore((state) => state.localDetectedAgentIdsByContext)
  const detected = readThisComputerDetectedAgents({
    localDetectedAgentIdsByContext: detectedByContext
  })
  const onHost = readHostDetectedAgents({ localDetectedAgentIdsByContext: detectedByContext })
  const settings = useAppStore((state) => state.settings)
  const ensureNativeDetectedAgents = useAppStore((state) => state.ensureNativeDetectedAgents)
  // null until the first read lands; an unknown status never offers an action.
  const [statuses, setStatuses] = useState<AgentHookInstallStatus[] | null>(null)
  const [busy, setBusy] = useState<AgentHookTarget | null>(null)

  const agents = (detected ?? []).filter(isAgentHookTarget)
  // Only detected agents' configs are read (each read is sync on main).
  const agentsKey = agents.join(',')
  const refresh = (): void => readStatuses(agentsKey, setStatuses)
  useEffect(() => {
    void ensureNativeDetectedAgents()
  }, [ensureNativeDetectedAgents])
  // Re-read disk whenever an answer lands here, on the card, or from another client.
  // By value: settings writes republish a fresh copy of unchanged answers (each read is sync on main).
  const consentKey = JSON.stringify(settings?.agentHookConsent ?? {})
  // While this row's own answer runs, disk isn't final yet; `change` reads once it finishes.
  const answering = useRef(false)
  useEffect(() => {
    if (!answering.current) {
      readStatuses(agentsKey, setStatuses)
    }
  }, [consentKey, agentsKey])
  useEffect(
    () => onAgentHookStatusesChanged(() => readStatuses(agentsKey, setStatuses)),
    [agentsKey]
  )

  if (agents.length === 0) {
    return null
  }

  const change = async (
    agent: AgentHookTarget,
    decision: 'granted' | 'declined'
  ): Promise<void> => {
    setBusy(agent)
    answering.current = true
    const failure = await decideAgentHooks(agent, decision)
    answering.current = false
    setBusy(null)
    refresh()
    if (failure !== null) {
      const label = formatAgentProductName(agent)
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

  return (
    <SettingsGroupNestedRows>
      {agents.map((agent) => {
        const status = statuses?.find((entry) => entry.agent === agent)
        // Disk is the truth: a failed removal still shows Installed with Remove.
        const present = status?.managedHooksPresent === true
        const approved = !present && readAgentHookConsent(settings, agent) === 'granted'
        // Only inside WSL: the relay adds its hooks there, which this computer's files can't show.
        const inWsl = onHost !== null && !onHost.includes(agent)
        // Codex writes its hooks on its own next start rather than at Install.
        const pending = approved && agent === 'codex' && !inWsl
        // Approved counts as on: Remove declines it, which also stops the WSL relay adding hooks there.
        const installed = present || approved
        // An unreadable config is unknown, not absent: offer a re-read instead of Install.
        const unreadable = !present && status?.state === 'error'
        return (
          <div key={agent} className="flex min-h-9 items-center gap-2.5 py-1.5 text-[13px]">
            <AgentTypeIcon agentType={agent} size={14} />
            <span className="w-32 shrink-0 truncate">{formatAgentProductName(agent)}</span>
            <span
              className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
              title={(unreadable ? status?.detail : inWsl ? '' : status?.configPath) || undefined}
            >
              {!status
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
                          : t('agentHookConsent.settings.notInstalled', 'Not installed')}
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="w-16"
              disabled={busy !== null || !status}
              onClick={
                unreadable ? refresh : () => void change(agent, installed ? 'declined' : 'granted')
              }
            >
              {busy === agent ? (
                <Loader2 className="animate-spin motion-reduce:animate-none" />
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
}

function readStatuses(
  agentsKey: string,
  setStatuses: (statuses: AgentHookInstallStatus[] | null) => void
): void {
  const asked = agentsKey ? agentsKey.split(',') : []
  void window.api.agentHookConsent.statuses(asked).then(setStatuses, () => setStatuses(null))
}

/** The failure detail when installing failed, '' when it failed without one, else null. */
async function decideAgentHooks(
  agent: AgentHookTarget,
  decision: 'granted' | 'declined'
): Promise<string | null> {
  try {
    const results = await window.api.agentHookConsent.decide({ agents: [agent], decision })
    const failed = results.find((status) =>
      decision === 'granted' ? isAgentHookInstallFailure(status) : status.state === 'error'
    )
    return failed ? (failed.detail ?? '') : null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
