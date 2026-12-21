import { useEffect, useRef, useState } from 'react'
import { ChevronRight, TriangleAlert } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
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
import type { AgentHookRowState } from '../../../../../../preload/api/preferences/settings-api'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SettingsGroupNestedRows } from '../../section-layout/SettingsGroup'
import { getAgentStatusHooksDescription, getAgentStatusHooksTitle } from './agent-status-hooks-copy'
import {
  AgentHookInstallFailedDialog,
  agentHookFailedTitle,
  agentHookFailureLine
} from './AgentHookInstallFailedDialog'

export function AgentStatusHooksSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const enabled = settings.agentStatusHooksEnabled !== false
  // Only a profile born on this desktop edits hooks per agent; every other profile keeps main's one switch.
  const listed =
    enabled && readAgentHookAdmission(settings) !== undefined && !isPairedWebClientWindow()
  const [open, setOpen] = useState(false)
  const title = getAgentStatusHooksTitle(t)
  return (
    <>
      <SettingsSwitchRow
        label={
          listed ? (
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
        onChange={() => {
          // Turning the switch back on starts with the list closed.
          setOpen(false)
          void updateSettings({ agentStatusHooksEnabled: !enabled })
        }}
        ariaLabel={title}
      />
      {listed && open ? <DetectedAgentHookRows settings={settings} /> : null}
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

type RowStates = {
  states: ReadonlyMap<string, AgentHookRowState> | null
  /** Shows the row a command returned, or waits for the read its settled hook write started. */
  settled: (agent: string, row?: AgentHookRowState) => Promise<void>
}

/** Reads each row's hooks on disk while the list is open, and again for rows whose hook write settles. */
function useAgentHookRowStates(ids: string): RowStates {
  const [states, setStates] = useState<ReadonlyMap<string, AgentHookRowState> | null>(null)
  const settled = useRef<RowStates['settled']>(async () => {})
  useEffect(() => {
    let live = true
    const latest = new Map<string, number>()
    const reading = new Map<string, Promise<void>>()
    let reads = 0
    const show = (rows: readonly AgentHookRowState[]): void =>
      setStates(
        (current) => new Map([...(current ?? []), ...rows.map((row) => [row.agent, row] as const)])
      )
    const read = async (agents: readonly string[]): Promise<void> => {
      if (!live) {
        return
      }
      const ticket = ++reads
      agents.forEach((agent) => latest.set(agent, ticket))
      const rows = (await window.api.settings.getAgentHookRows?.([...agents]).catch(() => [])) ?? []
      // A later read of the same row is newer than this one.
      const fresh = rows.filter((row) => latest.get(row.agent) === ticket)
      // An empty first read still mounts the list; a wholly superseded one changes nothing.
      if (live && (fresh.length || !rows.length)) {
        show(fresh)
      }
    }
    settled.current = async (agent, row) => {
      if (!row) {
        return reading.get(agent)
      }
      // The command's own read supersedes any older read still in flight for this row.
      latest.set(agent, ++reads)
      if (live) {
        show([row])
      }
    }
    const agents = ids.split(' ')
    // Every hook write, including this window's own, refreshes its rows here once.
    const unsubscribe = window.api.settings.onAgentHookOutcomes?.((outcomes) => {
      const affected = agents.filter((agent) => outcomes.includes(agent))
      if (affected.length) {
        const pending = read(affected)
        affected.forEach((agent) => reading.set(agent, pending))
      }
    })
    void read(agents)
    return () => {
      live = false
      unsubscribe?.()
    }
  }, [ids])
  return { states, settled: (agent, row) => settled.current(agent, row) }
}

function AgentHookRows({
  settings,
  detectedIds
}: {
  settings: GlobalSettings
  detectedIds: readonly string[]
}): React.JSX.Element | null {
  const agents = getAgentCatalog().filter(
    (entry) =>
      detectedIds.includes(entry.id) &&
      normalizeAgentHookWriteTarget(entry.id) === entry.id &&
      isTuiAgentEnabled(entry.id, settings.disabledTuiAgents)
  )
  const { states, settled } = useAgentHookRowStates(agents.map((entry) => entry.id).join(' '))
  if (!states) {
    return null
  }
  return (
    <SettingsGroupNestedRows className="pb-3">
      {agents.map((entry) => (
        <AgentHookRow
          key={entry.id}
          agent={entry.id}
          label={entry.label}
          selected={isAgentStatusHooksEnabledForAgent(settings, entry.id)}
          state={states.get(entry.id)}
          settled={settled}
        />
      ))}
    </SettingsGroupNestedRows>
  )
}

type RowCommand = { enabled: boolean; retry?: boolean }
type RowRequest = { id: number; command: RowCommand; failed?: boolean }

export function AgentHookRow({
  agent,
  label,
  selected,
  state,
  settled
}: {
  agent: ReturnType<typeof getAgentCatalog>[number]['id']
  label: string
  selected: boolean
  state: AgentHookRowState | undefined
  settled: RowStates['settled']
}): React.JSX.Element {
  const t = useTranslate()
  const requests = useRef(0)
  const [request, setRequest] = useState<RowRequest | null>(null)
  const [details, setDetails] = useState(false)
  const failure = state?.failure
  const save = (command: RowCommand): void => {
    const id = ++requests.current
    setRequest({ id, command })
    // An older request's result never overwrites a newer one's.
    const settle = (failed: boolean): void =>
      setRequest((current) =>
        current?.id === id ? (failed ? { id, command, failed } : null) : current
      )
    void (window.api.settings.setAgentHookEnabled?.({ agent, ...command }) ?? Promise.resolve())
      .then((row) => settled(agent, row))
      .then(
        () => settle(false),
        () => settle(true)
      )
  }
  // A failed removal leaves hooks on disk; a failed install leaves none.
  const checked =
    request && !request.failed
      ? request.command.enabled
      : failure
        ? failure.removing
        : selected && state?.present !== false
  const saveLine = t(
    'settings.agents.localSaveFailedAgent',
    '{{agent}} settings could not be saved. Try again.',
    {
      agent: label
    }
  )
  const box = request?.failed
    ? // Resubmits the same command, so a failed Try again keeps its retry guard.
      { line: saveLine, label: saveLine, open: () => save(request.command) }
    : failure
      ? {
          line: agentHookFailureLine(failure.status, t),
          label: agentHookFailedTitle(label, failure.removing, t),
          open: () => setDetails(true)
        }
      : null
  return (
    <div className="flex min-h-7 items-start gap-2.5 py-0.5 text-sm">
      <span className="flex h-5 shrink-0 items-center">
        <AgentIcon agent={agent} size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="leading-5 [overflow-wrap:anywhere]">{label}</div>
        {box ? (
          <button
            type="button"
            aria-label={box.label}
            onClick={box.open}
            className="mt-0.5 mb-1.5 flex w-fit max-w-full items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-left text-xs text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-destructive" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{box.line}</span>
            <ChevronRight aria-hidden className="mt-px size-3.5 shrink-0 text-muted-foreground" />
          </button>
        ) : null}
      </div>
      <Switch
        checked={checked}
        aria-label={label}
        onCheckedChange={(next) => save({ enabled: next })}
      />
      {details && failure ? (
        <AgentHookInstallFailedDialog
          status={failure.status}
          label={label}
          removing={failure.removing}
          onClose={() => setDetails(false)}
          onTryAgain={() => save({ enabled: !failure.removing, retry: true })}
        />
      ) : null}
    </div>
  )
}
