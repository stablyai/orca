import { structuredTargetSelectionsEqual } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  codexSwitchSpeed,
  normalizeCodexSwitchSpeed
} from '#shared/native-chat/input/session-options/codex-chat-speed'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isFastServiceTier } from '#shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { forgetHostModelCatalogSnapshots } from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import { useAppStore } from '@/store/index'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isAgentCliUpdateAgent } from '../../../../../../../shared/agent-launch/installation/agent-cli-update'
import { isRemoteServerOlderThanClientVersion } from '../../../../../../../shared/remote-runtime/host-updates/remote-server-version-skew'
import {
  AgentLaunchPickerDropdown,
  type AgentLaunchPickerDropdownPick
} from '../../../../agent/AgentLaunchPickerDropdown'
import { retryAgentPickerCatalog } from '../../../../agent/agent-launch-picker-acquisition'
import { useAgentPickerDraftScope } from '../../../../agent/agent-launch-picker-drafts'
import { agentLaunchSetupShownChoices } from '../../../../agent/agent-launch-setup-state'
import { agentPickerOpeningAgent } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { isTuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  codexChatPickDefaults,
  codexLiveSwitchDefaults,
  type AgentPickerDraft,
  type AgentPickerEntry
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentPickerEffectiveChoices } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-effective-choices'
import type {
  SessionOptionDescriptor,
  SessionOptionsCliUpdate,
  SessionOptionPickerWrite
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  sessionOptionsCliUpdateFromView,
  useNativeChatCliUpdate
} from '../../../host-access/native-chat-cli-update'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import { HarnessPendingSwitchNotice } from './HarnessPendingSwitchNotice'
import {
  NativeChatModelCliUpdatePrompt,
  resolveModelCliUpdatePrompt
} from './NativeChatModelCliUpdatePrompt'
import { useHarnessSwitcherEntries } from './use-harness-switcher-entries'
import {
  buildHarnessSwitcherChatEntries,
  harnessSwitcherValue,
  liveHarnessPick,
  switchModel,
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

type NativeChatHarnessSwitcherPopoverProps = {
  harnessSwitch: NativeChatHarnessSwitchControl
  model: SessionOptionDescriptor
  options: readonly SessionOptionDescriptor[]
  pendingIds: ReadonlySet<string>
  cliUpdate?: SessionOptionsCliUpdate
  onActiveCliUpdated?: () => void
  onSetOption: SessionOptionPickerWrite
  onClose: () => void
  onNotePick: () => void
}

function switchSpeed(
  selection: { agent: Agent; options?: Record<string, string> },
  chat?: AgentPickerDraft,
  entry?: AgentPickerEntry,
  retry?: NativeChatHarnessSwitchControl['targetSelection']
) {
  const { agent, options: picked } = selection
  const listed = entry && picked ? switchModel(entry, { model: picked.model }) : undefined
  if (agent === 'codex' && picked) {
    normalizeCodexSwitchSpeed(
      picked,
      entry?.catalog,
      picked.model,
      listed?.serviceTiers?.length ? undefined : chat?.choices.options?.fastMode
    )
  }
  const tier = listed?.serviceTiers?.find((item) => item.value === picked?.serviceTier)
  const speed =
    chat?.speedPicked || (retry && structuredTargetSelectionsEqual(retry, selection))
      ? codexSwitchSpeed(agent, picked, entry?.catalog)
      : undefined
  return { listed, fastTier: tier && isFastServiceTier(tier), speed }
}

function HarnessSwitcherBody({
  entries,
  harnessSwitch,
  model,
  options,
  pendingIds,
  cliUpdate,
  onActiveCliUpdated,
  onSetOption,
  onClose,
  onNotePick,
  paneAgent,
  onPaneChange,
  loadingAgents
}: NativeChatHarnessSwitcherPopoverProps & {
  entries: AgentPickerEntry[]
  loadingAgents?: number
  paneAgent: Agent | undefined
  onPaneChange: (agent: Agent) => void
}): React.JSX.Element {
  const t = useTranslate()
  const draftScope = useAgentPickerDraftScope()
  const { activeAgent, selectedAgent, pickedTargetSelection, unavailable, target } = harnessSwitch
  const [searchQuery, setSearchQuery] = useState('')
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
  const refusedSpeed = useRef<NativeChatHarnessSwitchControl['targetSelection']>(undefined)
  const close = () => void lastSwitch.current.then((saved) => saved && onClose())
  const openingAgent = agentPickerOpeningAgent(
    chatEntries,
    isTuiAgent(selectedAgent) ? selectedAgent : null,
    isTuiAgent(activeAgent) ? activeAgent : undefined
  )
  const displayedAgent = paneAgent ?? openingAgent ?? activeAgent
  useEffect(() => {
    if (target && isAgentCliUpdateAgent(displayedAgent)) {
      void useAppStore
        .getState()
        .checkAgentCliUpdatesOnOpen(target, { agents: [displayedAgent], refreshModelList: true })
    }
  }, [target, displayedAgent])
  const displayedEntry = chatEntries.find((entry) => entry.agent === displayedAgent)
  const displayedOwnerKey = displayedEntry?.ownerKey
  const onDisplayedCliUpdated = useCallback(() => {
    if (displayedAgent === activeAgent) {
      onActiveCliUpdated?.()
    }
    if (target) {
      forgetHostModelCatalogSnapshots(target, [displayedAgent])
    }
    if (displayedOwnerKey) {
      retryAgentPickerCatalog(displayedOwnerKey, displayedAgent, true)
    }
  }, [activeAgent, displayedAgent, displayedOwnerKey, onActiveCliUpdated, target])
  const paneCliUpdateView = useNativeChatCliUpdate(target, displayedAgent, onDisplayedCliUpdated)
  const displayedCliUpdate = useMemo(() => {
    const resolved = sessionOptionsCliUpdateFromView(paneCliUpdateView)
    return displayedAgent === activeAgent ? (resolved ?? cliUpdate) : resolved
  }, [paneCliUpdateView, displayedAgent, activeAgent, cliUpdate])
  const listedModelIds = useMemo(() => {
    const ids = new Set<string>()
    if (displayedEntry && displayedEntry.catalog.origin !== 'unknown') {
      displayedEntry.catalog.models.forEach((row) => ids.add(row.id))
    }
    if (displayedAgent === activeAgent && model.kind.type === 'select') {
      model.kind.choices.forEach((choice) => ids.add(choice.value))
    }
    return ids
  }, [displayedEntry, displayedAgent, activeAgent, model])
  const promptMatch = useMemo(
    () => resolveModelCliUpdatePrompt(displayedCliUpdate, listedModelIds, searchQuery),
    [displayedCliUpdate, listedModelIds, searchQuery]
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
  const pick: AgentLaunchPickerDropdownPick = (
    agent,
    draft,
    entry,
    _surface,
    _permissionPicked,
    modelPicked
  ) => {
    if (writing) {
      return
    }
    onNotePick()
    const retry = refusedSpeed.current
    refusedSpeed.current = undefined
    const chat = draft && { ...draft, surface: 'chat' as const }
    if (agent !== activeAgent) {
      const choices = chat && entry ? agentLaunchSetupShownChoices(entry, chat) : chat?.choices
      const defaults =
        chat && entry
          ? codexChatPickDefaults(
              entry,
              choices?.model && !chat.delegated?.includes('model')
                ? { ...chat, choices: { ...chat.choices, model: choices.model } }
                : chat,
              { ignoreEffortDelegation: true }
            )
          : {}
      const shownOptions =
        chat &&
        entry?.agent === 'codex' &&
        choices?.options?.serviceTier !== undefined &&
        agentPickerEffectiveChoices(entry, chat).options?.serviceTier === undefined
          ? Object.fromEntries(
              Object.entries(choices.options).filter(([key]) => key !== 'serviceTier')
            )
          : choices?.options
      const picked = choices
        ? switchOptionsFromChoices({ ...choices, options: { ...defaults, ...shownOptions } })
        : undefined
      const selection = { agent, options: picked }
      const { listed, fastTier, speed } = switchSpeed(selection, chat, entry, retry)
      const switched = harnessSwitch.switchTo(agent, picked, listed?.label, { fastTier, speed })
      lastSwitch.current = switched
      if (speed) {
        void switched.then((saved) => {
          if (!saved && lastSwitch.current === switched) {
            refusedSpeed.current = selection
          }
        })
      }
      return
    }
    const choices = chat && entry ? agentPickerEffectiveChoices(entry, chat) : chat?.choices
    const defaults = chat && entry ? codexLiveSwitchDefaults(entry, chat, model, live) : {}
    const picked = choices
      ? switchOptionsFromChoices({ ...choices, options: { ...defaults, ...choices.options } })
      : undefined
    const writes = liveHarnessPick(picked, live, entry, modelPicked, chat?.speedPicked)
    const apply = () => writes.forEach(([row, next, options]) => onSetOption(row, next, options))
    const switched = harnessSwitch.switchTo(agent)
    // Nothing staged: apply now so the picker never shows a gap; the host clear still runs.
    if (harnessSwitch.targetSelection && !harnessSwitch.pickedTargetSelection) {
      apply()
      lastSwitch.current = switched
      return
    }
    // Applied once the pick is saved, so a refused one changes nothing.
    lastSwitch.current = switched.then((saved) => {
      if (saved) {
        apply()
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
      disabled={harnessSwitch.switching}
      optionWriteInFlight={writing}
      selectAgentOnTab
      browseOnTab
      flatModelList
      variant="switcher"
      inPopover
      effortDefault={false}
      agentDisabledReason={agentDisabledReason}
      loadingAgents={loadingAgents}
      onPaneChange={onPaneChange}
      onSearchQueryChange={setSearchQuery}
      suppressEmptySearch={promptMatch !== null}
      modelListHeader={
        displayedCliUpdate && promptMatch ? (
          <NativeChatModelCliUpdatePrompt
            match={promptMatch}
            cliUpdate={displayedCliUpdate}
            density="switcher"
          />
        ) : null
      }
      onPick={pick}
      onClose={close}
      footer={
        <>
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
  const { entries, loadingAgents } = useHarnessSwitcherEntries(props.harnessSwitch, props.paneAgent)
  return <HarnessSwitcherBody {...props} entries={entries} loadingAgents={loadingAgents} />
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
      paneAgent={paneAgent}
      onPaneChange={setPaneAgent}
    />
  ) : (
    <ObservedHarnessSwitcherBody {...props} paneAgent={paneAgent} onPaneChange={setPaneAgent} />
  )
}
