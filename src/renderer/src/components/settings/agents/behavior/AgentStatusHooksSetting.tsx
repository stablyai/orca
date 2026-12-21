import { useState } from 'react'
import { ChevronRight, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useAgentHookInstallFailures } from '@/components/agent-hooks/agent-hook-install-failures'
import { Switch } from '@/components/ui/switch'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { cn } from '@/lib/class-names'
import {
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission
} from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isTuiAgentEnabled } from '../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SettingsGroupNestedRows } from '../../section-layout/SettingsGroup'
import { getAgentStatusHooksDescription, getAgentStatusHooksTitle } from './agent-status-hooks-copy'
import {
  AgentHookInstallFailedDialog,
  agentHookFailedTitle,
  agentHookFailureLine
} from './AgentHookInstallFailedDialog'

type AgentStatusHooksSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

export function AgentStatusHooksSetting({
  settings,
  updateSettings
}: AgentStatusHooksSettingProps): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const enabled = settings.agentStatusHooksEnabled !== false
  // Only a profile born on this desktop edits hooks per agent; every other profile keeps main's one switch.
  const listed = readAgentHookAdmission(settings) !== undefined && !isPairedWebClientWindow()
  const title = getAgentStatusHooksTitle(t)
  const toggle = (): void => {
    setOpen(false)
    const save = Promise.resolve(updateSettings({ agentStatusHooksEnabled: !enabled }))
    if (listed && enabled) {
      void save.then(() => toast.success(t('agentHooks.disabledAll', 'Disabled CLI hooks')))
    }
  }
  return (
    <>
      <SettingsSwitchRow
        label={
          listed && enabled ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="-mx-1 -my-0.5 inline-flex min-w-0 items-center gap-1.5 rounded-sm px-1 py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
            >
              {title}
              <ChevronRight
                aria-hidden
                className={cn(
                  'size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
                  open && 'rotate-90'
                )}
              />
            </button>
          ) : (
            title
          )
        }
        description={getAgentStatusHooksDescription(t)}
        checked={enabled}
        onChange={toggle}
        ariaLabel={title}
      />
      {listed && enabled && open ? <AgentHookRows settings={settings} /> : null}
    </>
  )
}

function setAgentHookEnabled(agent: string, enabled: boolean): void {
  void window.api.settings
    .setAgentHookEnabled?.({ agent, enabled })
    .catch((error: unknown) => console.error('Failed to save agent hooks:', error))
}

function AgentHookRows({ settings }: { settings: GlobalSettings }): React.JSX.Element {
  const t = useTranslate()
  const { detectedIds } = useDetectedAgents({ kind: 'local' }, 'all')
  const failures = useAgentHookInstallFailures()
  const [details, setDetails] = useState<string | null>(null)
  const agents = getAgentCatalog().filter(
    (entry) =>
      detectedIds?.includes(entry.id) &&
      normalizeAgentHookWriteTarget(entry.id) === entry.id &&
      isTuiAgentEnabled(entry.id, settings.disabledTuiAgents)
  )
  const detailsEntry = agents.find((entry) => entry.id === details)
  const detailsFailure = details ? failures.get(details) : undefined
  return (
    <SettingsGroupNestedRows className="pb-3">
      {agents.map((entry) => {
        const failure = failures.get(entry.id)
        // A failed install reads as off, so turning the row on is the retry.
        const checked = !failure && isAgentStatusHooksEnabledForAgent(settings, entry.id)
        return (
          <div key={entry.id} className="flex min-h-7 items-start gap-2.5 py-0.5 text-sm">
            <span className="flex h-5 shrink-0 items-center">
              <AgentIcon agent={entry.id} size={16} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="leading-5 [overflow-wrap:anywhere]">{entry.label}</div>
              {failure ? (
                <button
                  type="button"
                  aria-label={agentHookFailedTitle(entry.label, t)}
                  onClick={() => setDetails(entry.id)}
                  className="mt-0.5 mb-1.5 flex w-fit max-w-full items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-left text-xs text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <TriangleAlert className="mt-px size-3.5 shrink-0 text-destructive" />
                  <span className="min-w-0">{agentHookFailureLine(failure, t)}</span>
                  <ChevronRight
                    aria-hidden
                    className="mt-px size-3.5 shrink-0 text-muted-foreground"
                  />
                </button>
              ) : null}
            </div>
            <Switch
              checked={checked}
              aria-label={entry.label}
              onCheckedChange={(next) => setAgentHookEnabled(entry.id, next)}
            />
          </div>
        )
      })}
      {detailsEntry && detailsFailure ? (
        <AgentHookInstallFailedDialog
          status={detailsFailure}
          label={detailsEntry.label}
          onClose={() => setDetails(null)}
          onTryAgain={() => setAgentHookEnabled(detailsEntry.id, true)}
        />
      ) : null}
    </SettingsGroupNestedRows>
  )
}
