import { useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { editAgentHooks, setAllAgentHooks } from '@/components/agent-hooks/AgentHookNotices'
import { Switch } from '@/components/ui/switch'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { cn } from '@/lib/class-names'
import {
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission
} from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { isAgentStatusHooksEnabledForAgent } from '../../../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isTuiAgentEnabled } from '../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import * as hostSetting from '../../host-scope/use-host-setting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SettingsGroupNestedRows } from '../../section-layout/SettingsGroup'
import {
  getAgentStatusHooksDescription,
  getAgentStatusHooksTitle,
  getAgentStatusHooksWslDescription
} from './agent-status-hooks-copy'

type LocalProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

export function AgentStatusHooksSetting({
  settings,
  updateSettings,
  hostScope
}: LocalProps & { hostScope: SettingsHostScope }): React.JSX.Element {
  return hostScope.target.kind === 'environment' ? (
    <RemoteAgentStatusHooksSetting
      hostScope={hostScope}
      environmentId={hostScope.target.environmentId}
    />
  ) : (
    <LocalAgentStatusHooksSetting settings={settings} updateSettings={updateSettings} />
  )
}

const read = (reply: HostSettingsReply): boolean | undefined =>
  typeof reply.agentStatusHooksEnabled === 'boolean' ? reply.agentStatusHooksEnabled : undefined

function RemoteAgentStatusHooksSetting({
  hostScope,
  environmentId
}: {
  hostScope: SettingsHostScope
  environmentId: string
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = hostSetting.useSettingsHostLabel(hostScope.target)
  const remote = hostSetting.useServerSettingValue({
    environmentId: hostScope.available ? environmentId : null,
    read,
    updateFailedMessage: hostSetting.getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const isWslHost = useAppStoreKey('runtimeEnvironments', (environments) => {
    const environment = runtimeEnvironmentById(environments, environmentId)
    return environment !== undefined && isWslHostRuntimeEnvironment(environment)
  })
  const enabled = remote.setting.state === 'ready' && remote.setting.value
  const title = getAgentStatusHooksTitle(t)
  const description =
    !hostScope.available || remote.setting.state === 'error'
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : remote.setting.state === 'unsupported'
        ? hostSetting.getHostSettingUnsupportedNote(hostLabel, t)
        : isWslHost
          ? getAgentStatusHooksWslDescription(t)
          : getAgentStatusHooksDescription(t)
  return (
    <SettingsSwitchRow
      label={title}
      description={description}
      checked={enabled}
      disabled={!hostScope.available || remote.setting.state !== 'ready'}
      onChange={() => void remote.update({ agentStatusHooksEnabled: !enabled }, !enabled)}
      ariaLabel={title}
    />
  )
}

function LocalAgentStatusHooksSetting({ settings, updateSettings }: LocalProps): React.JSX.Element {
  const t = useTranslate()
  const enabled = settings.agentStatusHooksEnabled !== false
  // Only a profile born on this desktop edits hooks per agent; every other profile keeps main's one switch.
  const perAgent = readAgentHookAdmission(settings) !== undefined && !isPairedWebClientWindow()
  const listed = enabled && perAgent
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
          void (perAgent
            ? setAllAgentHooks(!enabled)
            : updateSettings({ agentStatusHooksEnabled: !enabled }))
        }}
        ariaLabel={title}
      />
      {listed && open ? <DetectedAgentHookRows settings={settings} /> : null}
    </>
  )
}

const NATIVE_INVENTORY = localAgentInventoryContextKey(undefined, true)

// Reads the inventory only while open; rows mount once it is known so they never shift.
function DetectedAgentHookRows({
  settings
}: {
  settings: GlobalSettings
}): React.JSX.Element | null {
  // These hooks belong to this computer, even while the current project runs in WSL.
  const detectedIds = useAppStoreEntry('localDetectedAgentIdsByContext', NATIVE_INVENTORY) ?? null
  const missing = detectedIds === null
  // Also runs on open: a known list is reused, and one whose detection failed is tried again.
  useEffect(() => void appStoreActions.ensureAllDetectedAgents(undefined, true), [missing])
  return detectedIds ? <AgentHookRows settings={settings} detectedIds={detectedIds} /> : null
}

type HooksOnDisk = {
  present: ReadonlyMap<string, boolean | null> | null
  /** Runs a change, then waits for a read that started after it. */
  settle: (change: () => Promise<void>) => Promise<void>
}

/** Reads every row's hooks on disk while the list is open, and again whenever they may have changed. */
function useHooksOnDisk(ids: string): HooksOnDisk {
  const [present, setPresent] = useState<HooksOnDisk['present']>(null)
  const refresh = useRef<(() => void) | null>(null)
  const reading = useRef<Promise<boolean> | null>(null)
  useEffect(() => {
    let live = true
    let started = 0
    let shown = 0
    /** False when the agent list changed meanwhile, so another read covers it. */
    const load = async (): Promise<boolean> => {
      started += 1
      const ticket = started
      const rows = await window.api.settings.getAgentHookRows?.(ids.split(' ')).catch(() => null)
      // An older read never replaces a newer one.
      if (live && ticket > shown) {
        shown = ticket
        setPresent((current) =>
          rows ? new Map(rows.map((row) => [row.agent, row.present])) : (current ?? new Map())
        )
      }
      return live
    }
    const read = (): void => {
      const next = load().finally(() => {
        reading.current = reading.current === next ? null : reading.current
      })
      reading.current = next
    }
    refresh.current = read
    window.addEventListener('focus', read)
    const unsubscribe = window.api.settings.onAgentHooksChanged?.(read)
    read()
    return () => {
      live = false
      refresh.current = null
      window.removeEventListener('focus', read)
      unsubscribe?.()
    }
  }, [ids])
  const settle: HooksOnDisk['settle'] = async (change) => {
    await change()
    // The change event may arrive on either side of this reply, so never count on its read.
    refresh.current?.()
    // A read for a list that changed meanwhile covers nothing, so follow the next one.
    while (reading.current && !(await reading.current)) {
      continue
    }
  }
  return { present, settle }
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
  const { present, settle } = useHooksOnDisk(agents.map((entry) => entry.id).join(' '))
  if (!present) {
    return null
  }
  return (
    <SettingsGroupNestedRows className="pb-3">
      {agents.map((entry) => (
        <AgentHookRow
          key={entry.id}
          agent={entry.id}
          label={entry.label}
          // An agent with no file to read shows its saved choice.
          on={present.get(entry.id) ?? isAgentStatusHooksEnabledForAgent(settings, entry.id)}
          settle={settle}
        />
      ))}
    </SettingsGroupNestedRows>
  )
}

function AgentHookRow({
  agent,
  label,
  on,
  settle
}: {
  agent: ReturnType<typeof getAgentCatalog>[number]['id']
  label: string
  on: boolean
  settle: HooksOnDisk['settle']
}): React.JSX.Element {
  const [target, setTarget] = useState<{ enabled: boolean } | null>(null)
  const save = async (enabled: boolean): Promise<void> => {
    const click = { enabled }
    setTarget(click)
    await settle(() => editAgentHooks({ agents: [agent], enabled }))
    // A newer click keeps its own target.
    setTarget((current) => (current === click ? null : current))
  }
  return (
    <div className="flex min-h-7 items-start gap-2.5 py-0.5 text-sm">
      <span className="flex h-5 shrink-0 items-center">
        <AgentIcon agent={agent} size={16} />
      </span>
      <div className="min-w-0 flex-1 leading-5 [overflow-wrap:anywhere]">{label}</div>
      <Switch
        checked={target?.enabled ?? on}
        aria-label={label}
        onCheckedChange={(enabled) => void save(enabled)}
      />
    </div>
  )
}
