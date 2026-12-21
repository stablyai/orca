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

export function AgentStatusHooksSetting({
  settings
}: {
  settings: GlobalSettings
}): React.JSX.Element {
  const t = useTranslate()
  const enabled = settings.agentStatusHooksEnabled !== false
  // Only a profile born on this desktop edits hooks per agent; every other profile keeps main's one switch.
  const listed = readAgentHookAdmission(settings) !== undefined && !isPairedWebClientWindow()
  const title = getAgentStatusHooksTitle(t)
  const toggle = (): void => {
    // Confirm only a committed save; a failed one leaves the switch on its saved value.
    void appStoreActions.updateSettingsOrThrow({ agentStatusHooksEnabled: !enabled }).then(
      () => {
        if (listed && enabled) {
          toast.success(t('agentHooks.disabledAll', 'Disabled CLI hooks'))
        }
      },
      () =>
        toast.error(
          t('settings.agents.localSaveFailed', 'Agent settings could not be saved. Try again.')
        )
    )
  }
  return listed && enabled ? (
    <AgentHookList settings={settings} title={title} onToggle={toggle} />
  ) : (
    <SettingsSwitchRow
      label={title}
      description={getAgentStatusHooksDescription(t)}
      checked={enabled}
      onChange={toggle}
      ariaLabel={title}
    />
  )
}

function AgentHookList({
  settings,
  title,
  onToggle
}: {
  settings: GlobalSettings
  title: string
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <>
      <SettingsSwitchRow
        label={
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
        }
        description={getAgentStatusHooksDescription(t)}
        checked
        onChange={onToggle}
        ariaLabel={title}
      />
      {open ? <DetectedAgentHookRows settings={settings} /> : null}
    </>
  )
}

// Reads the inventory only while open; rows mount once it is known so they never shift.
function DetectedAgentHookRows({
  settings
}: {
  settings: GlobalSettings
}): React.JSX.Element | null {
  const { detectedIds } = useDetectedAgents({ kind: 'local' }, 'all')
  return detectedIds ? <AgentHookRows settings={settings} detectedIds={detectedIds} /> : null
}

/** Main keeps each agent's latest failed hook write; an open list reads it and follows its updates. */
function useAgentHookInstallFailures(): ReadonlyMap<string, AgentHookInstallStatus> {
  const [failures, setFailures] = useState<ReadonlyMap<string, AgentHookInstallStatus>>(new Map())
  useEffect(() => {
    let live = true
    let updated = false
    const apply = (list: AgentHookInstallStatus[]): void => {
      if (live) {
        setFailures(new Map(list.map((status) => [status.agent, status])))
      }
    }
    const unsubscribe = window.api.settings.onAgentHookInstallFailures?.((list) => {
      updated = true
      apply(list)
    })
    // An update that lands first is newer than this snapshot.
    void window.api.settings.getAgentHookInstallFailures?.().then((list) => {
      if (!updated) {
        apply(list)
      }
    })
    return () => {
      live = false
      unsubscribe?.()
    }
  }, [])
  return failures
}

type RowSave = { request: number; retry?: boolean }
let rowSaveRequests = 0
const nextRowSaveRequest = (): number => ++rowSaveRequests

function AgentHookRows({
  settings,
  detectedIds
}: {
  settings: GlobalSettings
  detectedIds: readonly string[]
}): React.JSX.Element {
  const t = useTranslate()
  const failures = useAgentHookInstallFailures()
  // Each row's latest save request, with the choice Try again sends once it fails.
  const [saves, setSaves] = useState<ReadonlyMap<string, RowSave>>(new Map())
  const [details, setDetails] = useState<string | null>(null)
  const save = (args: { agent: string; enabled: boolean; retry?: boolean }): void => {
    const request = nextRowSaveRequest()
    const settle = (failed: boolean): void =>
      setSaves((current) =>
        // An older request's result never overwrites a newer one's.
        (current.get(args.agent)?.request ?? request) === request
          ? new Map(current).set(args.agent, { request, retry: failed ? args.enabled : undefined })
          : current
      )
    setSaves((current) => new Map(current).set(args.agent, { request }))
    void window.api.settings.setAgentHookEnabled?.(args).then(
      () => settle(false),
      () => settle(true)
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
        const selected = isAgentStatusHooksEnabledForAgent(settings, entry.id)
        const failure = failures.get(entry.id)
        // Main keeps a failed install only while selected and a failed removal only while not, so either flips the row.
        const checked = selected !== Boolean(failure)
        const saveError = saves.get(entry.id)?.retry
        const saveLine = t(
          'settings.agents.localSaveFailedAgent',
          '{{agent}} settings could not be saved. Try again.',
          { agent: entry.label }
        )
        const box =
          saveError !== undefined
            ? {
                line: saveLine,
                label: saveLine,
                open: () => save({ agent: entry.id, enabled: saveError })
              }
            : failure && selected
              ? {
                  line: agentHookFailureLine(failure, t),
                  label: agentHookFailedTitle(entry.label, t),
                  open: () => setDetails(entry.id)
                }
              : null
        return (
          <div key={entry.id} className="flex min-h-7 items-start gap-2.5 py-0.5 text-sm">
            <span className="flex h-5 shrink-0 items-center">
              <AgentIcon agent={entry.id} size={16} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="leading-5 [overflow-wrap:anywhere]">{entry.label}</div>
              {box ? (
                <button
                  type="button"
                  aria-label={box.label}
                  onClick={box.open}
                  className="mt-0.5 mb-1.5 flex w-fit max-w-full items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-left text-xs text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <TriangleAlert className="mt-px size-3.5 shrink-0 text-destructive" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{box.line}</span>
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
              onCheckedChange={(next) => save({ agent: entry.id, enabled: next })}
            />
          </div>
        )
      })}
      {detailsEntry && detailsFailure ? (
        <AgentHookInstallFailedDialog
          status={detailsFailure}
          label={detailsEntry.label}
          onClose={() => setDetails(null)}
          onTryAgain={() => save({ agent: detailsEntry.id, enabled: true, retry: true })}
        />
      ) : null}
    </SettingsGroupNestedRows>
  )
}
