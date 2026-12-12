import { useEffect, useMemo, useRef, useState } from 'react'
import { Command, CommandList } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isRemoteServerOlderThanClientVersion } from '../../../../../../../shared/remote-runtime/host-updates/remote-server-version-skew'
import {
  AgentLaunchPickerDropdown,
  type AgentLaunchPickerDropdownPick
} from '../../../../agent/AgentLaunchPickerDropdown'
import { useAgentPickerDraftScope } from '../../../../agent/agent-launch-picker-drafts'
import { agentLaunchSetupShownChoices } from '../../../../agent/agent-launch-setup-state'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  agentPickerEffectiveChoices,
  codexChatPickDefaults
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-effective-choices'
import type {
  SessionOptionDescriptor,
  SessionOptionsCliUpdate,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import { HarnessPendingSwitchNotice } from './HarnessPendingSwitchNotice'
import { NativeChatModelNeedsCliUpdateRow } from './NativeChatModelNeedsCliUpdateRow'
import { useHarnessSwitcherEntries } from './use-harness-switcher-entries'
import {
  buildHarnessSwitcherChatEntries,
  harnessSwitcherValue,
  liveHarnessPick,
  switchModelLabel,
  switchOptionsFromChoices
} from './native-chat-harness-switcher-options'

type Agent = AgentPickerEntry['agent']

let cachedClientAppVersion: string | null = null
let clientAppVersionPromise: Promise<string | null> | null = null

function readClientAppVersionOnce(): Promise<string | null> {
  if (cachedClientAppVersion !== null) {
    return Promise.resolve(cachedClientAppVersion)
  }
  clientAppVersionPromise ??= Promise.resolve(window.api?.updater?.getVersion?.())
    .then((version) => {
      const trimmed = typeof version === 'string' ? version.trim() : ''
      cachedClientAppVersion = trimmed || null
      return cachedClientAppVersion
    })
    .catch(() => null)
    .finally(() => {
      clientAppVersionPromise = null
    })
  return clientAppVersionPromise
}

function useClientAppVersion(enabled: boolean): string | null {
  const [version, setVersion] = useState<string | null>(() => cachedClientAppVersion)
  useEffect(() => {
    if (!enabled || cachedClientAppVersion !== null) {
      return
    }
    let cancelled = false
    void readClientAppVersionOnce().then((resolved) => {
      if (!cancelled && resolved !== null) {
        setVersion(resolved)
      }
    })
    return () => {
      cancelled = true
    }
  }, [enabled])
  return cachedClientAppVersion ?? version
}

export function resetClientAppVersionForTests(): void {
  cachedClientAppVersion = null
  clientAppVersionPromise = null
}

type NativeChatHarnessSwitcherPopoverProps = {
  harnessSwitch: NativeChatHarnessSwitchControl
  model: SessionOptionDescriptor
  options: readonly SessionOptionDescriptor[]
  pendingIds: ReadonlySet<string>
  cliUpdate?: SessionOptionsCliUpdate
  onSetOption: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
  onClose: () => void
  onNotePick: () => void
}

function HarnessSwitcherBody({
  entries,
  harnessSwitch,
  model,
  options,
  pendingIds,
  cliUpdate,
  onSetOption,
  onClose,
  onNotePick,
  onPaneChange
}: NativeChatHarnessSwitcherPopoverProps & {
  entries: AgentPickerEntry[]
  onPaneChange: (agent: Agent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const draftScope = useAgentPickerDraftScope()
  const { activeAgent, selectedAgent, pickedTargetSelection, unavailable } = harnessSwitch
  const hostName = useAppStateValue((state) =>
    unavailable
      ? runtimeEnvironmentById(state.runtimeEnvironments, unavailable.environmentId)?.name.trim() ||
        null
      : null
  )
  const needHostVersion = unavailable?.reason === 'host-unsupported'
  const hostAppVersion = useRuntimeHostStatusViewSelector(
    needHostVersion ? unavailable.environmentId : null,
    (entry) => entry?.status?.appVersion?.trim() || entry?.appVersion?.trim() || null
  )
  const clientAppVersion = useClientAppVersion(needHostVersion && hostAppVersion !== null)
  const hostOutdated =
    needHostVersion && isRemoteServerOlderThanClientVersion(hostAppVersion, clientAppVersion)
  const lockReason = useMemo(() => {
    if (!unavailable) {
      return null
    }
    const host = hostName || t('components.native-chat.harnessSwitch.thisServer', 'this server')
    if (unavailable.reason === 'host-unreachable') {
      return t(
        'components.native-chat.harnessSwitch.hostUnreachable',
        "Can't reach {{host}}, so agents can't be switched right now",
        { host }
      )
    }
    if (hostOutdated) {
      return t(
        'components.native-chat.harnessSwitch.updateHostToSwitchAgents',
        'Switching needs a newer version on {{host}}',
        { host }
      )
    }
    return hostName
      ? t('components.native-chat.harnessSwitch.hostOff', "{{host}} can't switch agents yet", {
          host: hostName
        })
      : t('components.native-chat.harnessSwitch.serverOff', "This server can't switch agents yet")
  }, [hostName, hostOutdated, unavailable, t])
  const agentDisabledReason = useMemo(
    () =>
      lockReason
        ? (entry: AgentPickerEntry) => (entry.agent === activeAgent ? null : lockReason)
        : undefined,
    [activeAgent, lockReason]
  )
  const live = useMemo(() => [model, ...options], [model, options])
  const effort = options.find((row) => row.id === 'effort')
  const effortLevel =
    effort?.kind.type === 'select' && effort.valueSource !== 'unknown'
      ? effort.kind.currentValue
      : undefined
  const chatEntries = useMemo(
    () =>
      buildHarnessSwitcherChatEntries(
        entries,
        activeAgent,
        selectedAgent,
        effortLevel,
        model,
        options
      ),
    [entries, activeAgent, selectedAgent, effortLevel, model, options]
  )
  // The picker closes only once the pick it took is saved, so a refused one stays in view.
  const lastSwitch = useRef(Promise.resolve(true))
  const close = () => void lastSwitch.current.then((saved) => saved && onClose())
  const needsUpdate = cliUpdate?.models.filter(
    (row) =>
      model.kind.type !== 'select' || !model.kind.choices.some((choice) => choice.value === row.id)
  )
  const value = useMemo(
    () => harnessSwitcherValue(pickedTargetSelection, activeAgent, live),
    [pickedTargetSelection, activeAgent, live]
  )
  // Every pick goes on the draft the next send carries; the running agent's also applies now.
  // The surface (Enter, Use) is ignored: the composer only closes, it never opens anything.
  // A pick resolves as a chat, never as the agent's preferred Terminal setup.
  // A live write in flight holds further picks, rail ones too, which it would drop.
  const writing = live.some((row) => pendingIds.has(row.id))
  const pick: AgentLaunchPickerDropdownPick = (agent, draft, entry) => {
    if (writing) {
      return
    }
    onNotePick()
    const chat = draft && { ...draft, surface: 'chat' as const }
    const choices =
      chat && entry
        ? agent !== activeAgent
          ? agentLaunchSetupShownChoices(entry, chat)
          : agentPickerEffectiveChoices(entry, chat)
        : chat?.choices
    const defaults =
      chat &&
      entry &&
      (agent !== activeAgent ||
        (model.kind.type === 'select' && model.kind.currentValue !== chat.choices.model))
        ? codexChatPickDefaults(entry, chat)
        : {}
    const picked = choices
      ? switchOptionsFromChoices({ ...choices, options: { ...defaults, ...choices.options } })
      : undefined
    if (agent !== activeAgent) {
      const label = entry && choices ? switchModelLabel(entry, choices) : undefined
      lastSwitch.current = harnessSwitch.switchTo(agent, picked, label)
      return
    }
    // Applied once the pick is saved, so a refused one changes nothing.
    const writes = liveHarnessPick(picked, live)
    lastSwitch.current = harnessSwitch.switchTo(agent).then((saved) => {
      if (saved) {
        writes.forEach(([row, next]) => onSetOption(row, next))
      }
      return saved
    })
  }
  return (
    <AgentLaunchPickerDropdown
      entries={chatEntries}
      agent={isTuiAgent(selectedAgent) ? selectedAgent : null}
      keptAgent={isTuiAgent(activeAgent) ? activeAgent : undefined}
      value={value}
      draftScope={draftScope}
      disabled={harnessSwitch.switching || writing}
      selectAgentOnTab
      browseOnTab
      variant="switcher"
      inPopover
      effortDefault={false}
      agentDisabledReason={agentDisabledReason}
      onPaneChange={onPaneChange}
      onPick={pick}
      onClose={close}
      footer={
        <>
          {cliUpdate && needsUpdate?.length ? (
            <div className="shrink-0 border-t border-border p-1">
              <Command>
                <CommandList>
                  {needsUpdate.map((row) => (
                    <NativeChatModelNeedsCliUpdateRow key={row.id} model={row} update={cliUpdate} />
                  ))}
                </CommandList>
              </Command>
            </div>
          ) : null}
          <HarnessPendingSwitchNotice harnessSwitch={harnessSwitch} onNotePick={onNotePick} />
          {lockReason ? (
            <div
              role="status"
              className="shrink-0 border-t border-border px-2.5 py-1.5 text-xs text-muted-foreground"
            >
              {lockReason}
            </div>
          ) : null}
        </>
      }
    />
  )
}

function ObservedHarnessSwitcherBody(
  props: NativeChatHarnessSwitcherPopoverProps & {
    paneAgent: Agent | undefined
    onPaneChange: (agent: Agent) => void
  }
): React.JSX.Element {
  const entries = useHarnessSwitcherEntries(props.harnessSwitch, props.paneAgent)
  return <HarnessSwitcherBody {...props} entries={entries} />
}

/** The launch picker as the composer's agent and model pick; mounted only while open. */
export function NativeChatHarnessSwitcherPopover(
  props: NativeChatHarnessSwitcherPopoverProps
): React.JSX.Element {
  const [paneAgent, setPaneAgent] = useState<Agent>()
  return props.harnessSwitch.entries ? (
    <HarnessSwitcherBody
      {...props}
      entries={props.harnessSwitch.entries}
      onPaneChange={setPaneAgent}
    />
  ) : (
    <ObservedHarnessSwitcherBody {...props} paneAgent={paneAgent} onPaneChange={setPaneAgent} />
  )
}
