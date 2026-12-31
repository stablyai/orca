import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { agentCliProductName } from '@/components/agent-cli-update/agent-cli-product-name'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
import { Button } from '@/components/ui/button'
import { isFastServiceTier } from '#shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { forgetHostModelCatalogSnapshots } from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import { useAppStore } from '@/store/index'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isAgentCliUpdateAgent } from '#shared/agent-launch/installation/agent-cli-update'
import { isRemoteServerOlderThanClientVersion } from '#shared/remote-runtime/host-updates/remote-server-version-skew'
import {
  AgentLaunchPickerDropdown,
  type AgentLaunchPickerDropdownPick
} from '../../../../agent/AgentLaunchPickerDropdown'
import { retryAgentPickerCatalog } from '../../../../agent/agent-launch-picker-acquisition'
import { useAgentPickerDraftScope } from '../../../../agent/agent-launch-picker-drafts'
import { agentLaunchSetupShownChoices } from '../../../../agent/agent-launch-setup-state'
import { agentPickerOpeningAgent } from '#shared/agent-launch/picker/agent-launch-picker-listing'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  codexChatPickDefaults,
  codexLiveSwitchDefaults,
  type AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import { agentPickerEffectiveChoices } from '#shared/agent-launch/picker/agent-launch-picker-effective-choices'
import type {
  SessionOptionDescriptor,
  SessionOptionsCliUpdate,
  SessionOptionPickerWrite
} from '#shared/native-chat/input/native-chat-session-options'
import {
  sessionOptionsCliUpdateFromView,
  useNativeChatCliUpdate
} from '../../../host-access/native-chat-cli-update'
import type { NativeChatHarnessSwitchControl } from '../structured/use-native-chat-harness-switch'
import { HarnessPendingSwitchNotice } from './HarnessPendingSwitchNotice'
import { NativeChatModelCliUpdatePrompt } from './NativeChatModelCliUpdatePrompt'
import { resolveModelCliUpdatePrompt } from '#shared/native-chat/input/session-options/native-chat-model-cli-update'
import { useHarnessSwitcherEntries, type HarnessChatRow } from './use-harness-switcher-entries'
import { customChatChoice } from '@/components/agent/custom-chat-picker'
import {
  buildHarnessSwitcherChatEntries,
  harnessSwitcherValue,
  liveHarnessPick,
  mergeLiveActiveCatalog,
  modelRowStillLoading,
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

function ClaudeUpdateSettingsButton({
  target,
  onClose
}: {
  target: NonNullable<NativeChatHarnessSwitchControl['target']>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const settings = openAgentSettingsAction(target, t)
  const product = agentCliProductName('claude', t)
  return (
    <Button
      type="button"
      variant="ghost-muted-inset"
      size="xs"
      className="h-auto min-h-6 w-full flex-wrap justify-between text-left whitespace-normal"
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.stopPropagation()
        }
      }}
      onClick={() => {
        onClose()
        settings.onClick()
      }}
    >
      <span>
        {product} · {t('agentCliUpdate.updateAvailable', 'Update available')}
      </span>
      <span className="text-foreground">{settings.label}</span>
    </Button>
  )
}

// The picker closes only once the pick it took is saved, so a refused one stays in view.
function useCloseAfterSwitch(onClose: () => void) {
  const lastSwitch = useRef(Promise.resolve(true))
  const close = () => void lastSwitch.current.then((saved) => saved && onClose())
  const track = (pick: Promise<boolean>) => {
    lastSwitch.current = pick
  }
  return { close, track }
}

function HarnessSwitcherBody({
  entries,
  customChats,
  customModels,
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
  customChats?: HarnessChatRow[]
  customModels?: ReadonlyMap<string, AgentPickerEntry['catalog']>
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
  const chatEntries = useMemo(
    () =>
      buildHarnessSwitcherChatEntries(
        entries,
        activeAgent,
        selectedAgent,
        effort?.kind.type === 'select' && effort.valueSource !== 'unknown'
          ? effort.kind.currentValue
          : undefined,
        model,
        options
      ),
    [entries, activeAgent, selectedAgent, effort, model, options]
  )
  const { close, track } = useCloseAfterSwitch(onClose)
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
  const showUpdateSettings =
    !unavailable &&
    !searchQuery.trim() &&
    paneCliUpdateView?.update?.agent === 'claude' &&
    paneCliUpdateView.update.runnable &&
    !paneCliUpdateView.run
  const value = useMemo(
    () => harnessSwitcherValue(pickedTargetSelection, activeAgent, live),
    [pickedTargetSelection, activeAgent, live]
  )
  // Every pick goes on the draft the next send carries; the running agent's also applies now.
  // The surface (Enter, Use) is ignored: the composer only closes, it never opens anything.
  // A pick resolves as a chat, never as the agent's preferred Terminal setup.
  // A live write in flight holds further picks, rail ones too, which it would drop.
  const writing = live.some((row) => pendingIds.has(row.id))
  const applyActive = (
    picked: Record<string, string> | undefined,
    entry?: AgentPickerEntry,
    modelPicked?: boolean,
    speedPicked?: boolean
  ) => {
    const writes = liveHarnessPick(picked, live, entry, modelPicked, speedPicked)
    const apply = () => writes.forEach(([row, next, options]) => onSetOption(row, next, options))
    const switched = harnessSwitch.switchTo(activeAgent)
    // Nothing staged: apply now, even before the chat can switch agents; the host clear still runs.
    if (!harnessSwitch.pickedTargetSelection && !harnessSwitch.clearingPick) {
      apply()
      track(Promise.resolve(true))
      return
    }
    // Applied once the pick is saved, so a refused one changes nothing.
    track(
      switched.then((saved) => {
        if (saved) {
          apply()
        }
        return saved
      })
    )
  }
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
      const listed = entry && choices ? switchModel(entry, choices) : undefined
      const tier = listed?.serviceTiers?.find((item) => item.value === picked?.serviceTier)
      const fast = tier && isFastServiceTier(tier)
      track(harnessSwitch.switchTo(agent, picked, listed?.label, undefined, fast))
      return
    }
    const choices = chat && entry ? agentPickerEffectiveChoices(entry, chat) : chat?.choices
    const defaults = chat && entry ? codexLiveSwitchDefaults(entry, chat, model, live) : {}
    const picked = choices
      ? switchOptionsFromChoices({ ...choices, options: { ...defaults, ...choices.options } })
      : undefined
    applyActive(picked, entry, modelPicked, chat?.speedPicked)
  }
  return (
    <AgentLaunchPickerDropdown
      entries={chatEntries}
      choices={customChats?.map((row) => {
        const label = row.displayName ?? row.agent
        const active = row.agent === activeAgent
        const takePick = () => {
          if (writing || harnessSwitch.switching || unavailable) {
            return false
          }
          onNotePick()
          return true
        }
        const staged =
          pickedTargetSelection?.agent === row.agent ? pickedTargetSelection.options : undefined
        const saved = customModels?.get(row.agent) ?? { origin: 'unknown' as const }
        const catalog = active
          ? mergeLiveActiveCatalog({ agent: row.agent, catalog: saved }, model, options).catalog
          : saved
        return customChatChoice({
          agent: row.agent,
          label,
          executionHostId: row.executionHostId,
          checked: selectedAgent === row.agent,
          catalog,
          model:
            active && model.kind.type === 'select'
              ? (model.fallbackModel ?? model.kind.currentValue)
              : staged?.model,
          effort: active ? undefined : staged?.effort,
          modelDisabled: active && !model.settable && !modelRowStillLoading(model),
          live: active
            ? {
                effort,
                onEffort: (effort) => {
                  if (takePick()) {
                    applyActive({ effort })
                  }
                }
              }
            : undefined,
          onPick: (picked, effort) => {
            if (!takePick()) {
              return
            }
            if (active) {
              applyActive({ model: picked.id }, undefined, true)
            } else {
              const options = { model: picked.id, ...(effort ? { effort } : {}) }
              track(harnessSwitch.switchTo(row.agent, options, picked.label))
            }
          },
          onSelect: () => {
            if (!takePick()) {
              return
            }
            track(harnessSwitch.switchTo(row.agent, undefined, label))
            close()
          }
        })
      })}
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
        ) : target && showUpdateSettings ? (
          <ClaudeUpdateSettingsButton target={target} onClose={onClose} />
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
  const inventory = useHarnessSwitcherEntries(props.harnessSwitch, props.paneAgent)
  return <HarnessSwitcherBody {...props} {...inventory} />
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
