import { useEffect, useState } from 'react'
import { ChevronRight, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Switch } from '@/components/ui/switch'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import {
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission
} from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { AgentHookInstallStatus } from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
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

// Placeholder rows while a cold local detection runs, so the open list does not jump.
const LOADING_ROW_COUNT = 3

export function AgentStatusHooksSetting({
  settings
}: {
  settings: GlobalSettings
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const enabled = settings.agentStatusHooksEnabled !== false
  // Only a profile born on this desktop edits hooks per agent; every other profile keeps main's one switch.
  const listed = readAgentHookAdmission(settings) !== undefined && !isPairedWebClientWindow()
  const title = getAgentStatusHooksTitle(t)
  const toggle = (): void => {
    // Confirm only a committed save; a failed one leaves the switch on its saved value.
    void appStoreActions.updateSettingsOrThrow({ agentStatusHooksEnabled: !enabled }).then(
      () => {
        setOpen(false)
        if (listed && enabled) {
          toast.success(t('agentHooks.disabledAll', 'Disabled CLI hooks'))
        }
      },
      (error: unknown) => console.error('Failed to update settings:', error)
    )
  }
  return (
    <>
      <SettingsSwitchRow
        label={
          listed && enabled ? (
            <button
              type="button"
              aria-expanded={open}
              aria-label={title}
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

function setAgentHookEnabled(args: { agent: string; enabled: boolean; retry?: boolean }): void {
  void window.api.settings
    .setAgentHookEnabled?.(args)
    .catch((error: unknown) => console.error('Failed to save agent hooks:', error))
}

/** Main keeps each agent's latest failed install; an open list reads it and follows its updates. */
function useAgentHookInstallFailures(): ReadonlyMap<string, AgentHookInstallStatus> {
  const [failures, setFailures] = useState<ReadonlyMap<string, AgentHookInstallStatus>>(new Map())
  useEffect(() => {
    let live = true
    const apply = (list: AgentHookInstallStatus[]): void => {
      if (live) {
        setFailures(new Map(list.map((status) => [status.agent, status])))
      }
    }
    const unsubscribe = window.api.settings.onAgentHookInstallFailures?.(apply)
    void window.api.settings.getAgentHookInstallFailures?.().then(apply)
    return () => {
      live = false
      unsubscribe?.()
    }
  }, [])
  return failures
}

function AgentHookRows({ settings }: { settings: GlobalSettings }): React.JSX.Element {
  const t = useTranslate()
  const { detectedIds } = useDetectedAgents({ kind: 'local' }, 'all')
  const failures = useAgentHookInstallFailures()
  const [details, setDetails] = useState<string | null>(null)
  if (!detectedIds) {
    return (
      <SettingsGroupNestedRows className="pb-3">
        <div aria-hidden>
          {Array.from({ length: LOADING_ROW_COUNT }, (_, index) => (
            <div key={index} className="flex min-h-7 items-center gap-2.5 py-0.5">
              <span className="size-4 shrink-0 rounded-sm bg-muted" />
              <span className="h-2 w-24 rounded-sm bg-muted" />
              <span className="ml-auto h-5 w-9 shrink-0 rounded-full bg-muted" />
            </div>
          ))}
        </div>
      </SettingsGroupNestedRows>
    )
  }
  const agents = getAgentCatalog().filter(
    (entry) =>
      detectedIds.includes(entry.id) &&
      normalizeAgentHookWriteTarget(entry.id) === entry.id &&
      isTuiAgentEnabled(entry.id, settings.disabledTuiAgents)
  )
  const detailsEntry = agents.find((entry) => entry.id === details)
  const detailsFailure = details ? failures.get(details) : undefined
  return (
    <SettingsGroupNestedRows className="pb-3">
      {agents.map((entry) => {
        const checked = isAgentStatusHooksEnabledForAgent(settings, entry.id)
        const failure = checked ? failures.get(entry.id) : undefined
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
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {agentHookFailureLine(failure, t)}
                  </span>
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
              onCheckedChange={(next) => setAgentHookEnabled({ agent: entry.id, enabled: next })}
            />
          </div>
        )
      })}
      {detailsEntry && detailsFailure ? (
        <AgentHookInstallFailedDialog
          status={detailsFailure}
          label={detailsEntry.label}
          onClose={() => setDetails(null)}
          onTryAgain={() =>
            setAgentHookEnabled({ agent: detailsEntry.id, enabled: true, retry: true })
          }
        />
      ) : null}
    </SettingsGroupNestedRows>
  )
}
