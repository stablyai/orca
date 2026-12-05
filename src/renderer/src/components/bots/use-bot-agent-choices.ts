import { useCallback, useEffect, useMemo, useState } from 'react'
import { botHostTarget } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { AgentDetectionTarget } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import {
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  BotHomeModeSchema,
  isBotAgent,
  isBotNativeChatAgent,
  type BotAgent,
  type BotHomeMode
} from '../../../../shared/bot-types'
import { useAgentMenuObservation } from '../agent/launch-menu/use-new-tab-agent-menu-rows'
import type {
  AgentMenuRowsTarget,
  NewTabAgentMenuModel
} from '../agent/launch-menu/new-tab-agent-menu-model'
import {
  botAgentAvailability,
  botAgentChoices,
  resolveBotAgentLaunchDefaults,
  resolveConfiguredBotHomeMode,
  resolveDefaultBotAgentSetup,
  type BotDefaultAgentSettings,
  type DefaultBotAgentSetup
} from '../../../../shared/bots/bot-agent-choices'
import { BotLaunchSchema, type BotLaunch } from '../../../../shared/bots/bot-launch'
import { useWslHostDistro } from '@/components/wsl-host-mark/WslHostMark'

type RemoteHostAgentDefaults = {
  defaultAgent?: BotAgent
  defaultHomeMode?: BotHomeMode
  defaultLaunch?: BotLaunch
  defaultPermissionMode?: AgentChatPermissionMode
}

const remoteDefaultsCache = new Map<string, Promise<RemoteHostAgentDefaults | null>>()

function readRemoteHostAgentDefaults(
  hostId: ExecutionHostId,
  cacheKey: string
): Promise<RemoteHostAgentDefaults | null> {
  const existing = remoteDefaultsCache.get(cacheKey)
  if (existing) {
    return existing
  }
  const pending = callRuntimeRpc<{
    defaultAgent?: unknown
    defaultHomeMode?: unknown
    defaultLaunch?: unknown
    defaultPermissionMode?: unknown
  }>(botHostTarget(hostId), 'bots.agentChoices').then(
    (result): RemoteHostAgentDefaults => {
      const modeParsed = BotHomeModeSchema.safeParse(result.defaultHomeMode)
      const launchParsed = BotLaunchSchema.safeParse(result.defaultLaunch)
      return {
        ...(typeof result.defaultAgent === 'string' && isBotAgent(result.defaultAgent)
          ? { defaultAgent: result.defaultAgent }
          : {}),
        ...(modeParsed.success ? { defaultHomeMode: modeParsed.data } : {}),
        ...(launchParsed.success ? { defaultLaunch: launchParsed.data } : {}),
        ...(isAgentChatPermissionMode(result.defaultPermissionMode)
          ? { defaultPermissionMode: result.defaultPermissionMode }
          : {})
      }
    },
    () => {
      remoteDefaultsCache.delete(cacheKey)
      return null
    }
  )
  remoteDefaultsCache.set(cacheKey, pending)
  return pending
}

function useRemoteHostAgentDefaults(
  hostId: ExecutionHostId,
  open: boolean
): RemoteHostAgentDefaults | null {
  const key = useAppStateValue((state) => {
    if (!open || hostId === LOCAL_EXECUTION_HOST_ID) {
      return ''
    }
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind !== 'runtime') {
      return ''
    }
    const env = state.runtimeEnvironments?.find((entry) => entry.id === parsed.environmentId)
    return `${hostId}|${env?.runtimeId ?? ''}|${env?.pairingRevision ?? 0}`
  })
  const [answer, setAnswer] = useState<{ key: string; value: RemoteHostAgentDefaults | null }>()
  useEffect(() => {
    if (!key) {
      return
    }
    let live = true
    void readRemoteHostAgentDefaults(hostId, key).then((value) => {
      if (live) {
        setAnswer({ key, value })
      }
    })
    return () => {
      live = false
    }
  }, [hostId, key])
  return key && answer?.key === key ? answer.value : null
}

export type BotAgentMenu = {
  model: NewTabAgentMenuModel
  choices: BotAgent[]
  uiChoices: BotAgent[]
  cliChoices: BotAgent[]
  defaultSetup: DefaultBotAgentSetup
  defaultHomeMode: BotHomeMode
  /** The host's default agent while a bot can start it there without installing it first; while the
   *  menu loads, the host's default as known so far, so New bot doesn't open on another agent first. */
  defaultAgent: BotAgent | undefined
  defaultLaunch?: BotLaunch
  defaultPermissionMode?: AgentChatPermissionMode
  choicesForMode: (mode?: BotHomeMode) => BotAgent[]
  availabilityFor: (agent: BotAgent, mode?: BotHomeMode) => ReturnType<typeof botAgentAvailability>
  defaultsForAgent: (agent: BotAgent) => DefaultBotAgentSetup
}

export function useBotAgentMenu(
  hostId: ExecutionHostId,
  open: boolean,
  current?: BotAgent,
  installedOnly = false
): BotAgentMenu {
  const home = useMemo<AgentMenuRowsTarget>(
    () => ({ workspace: { kind: 'folder', executionHostId: hostId } }),
    [hostId]
  )
  const detection = useMemo<AgentDetectionTarget>(() => {
    const target = botHostTarget(hostId)
    return target.kind === 'environment'
      ? { kind: 'runtime', environmentId: target.environmentId }
      : target
  }, [hostId])
  const desktopSettings = useAppStateValue((state) => state.settings)
  const { model, preferences } = useAgentMenuObservation(home, open, detection, {
    offerAgentSetup: true
  })
  const remoteDefaults = useRemoteHostAgentDefaults(hostId, open)
  const effectiveSettings = useMemo<BotDefaultAgentSettings | undefined>(() => {
    const base: BotDefaultAgentSettings = {
      ...desktopSettings,
      ...preferences,
      ...(model.state === 'settled' && model.pickerContext?.settings
        ? model.pickerContext.settings
        : {})
    }
    if (
      base.defaultTuiAgent === undefined &&
      model.state === 'settled' &&
      model.defaultTuiAgent !== undefined
    ) {
      return { ...base, defaultTuiAgent: model.defaultTuiAgent }
    }
    return base
  }, [desktopSettings, preferences, model])

  const choices = useMemo(
    () => botAgentChoices(model, current, installedOnly),
    [model, current, installedOnly]
  )
  const uiChoices = useMemo(
    () =>
      botAgentChoices(
        model,
        current && isBotNativeChatAgent(current) ? current : undefined,
        installedOnly,
        'ui'
      ),
    [model, current, installedOnly]
  )
  const cliChoices = useMemo(
    () => botAgentChoices(model, current, installedOnly, 'cli'),
    [model, current, installedOnly]
  )
  const choicesForMode = useCallback(
    (mode?: BotHomeMode): BotAgent[] =>
      mode === 'cli' ? cliChoices : mode === 'ui' ? uiChoices : choices,
    [cliChoices, uiChoices, choices]
  )

  const localDefaultSetup = useMemo(
    () => resolveDefaultBotAgentSetup(effectiveSettings, model),
    [effectiveSettings, model]
  )
  const defaultSetup = useMemo<DefaultBotAgentSetup>(() => {
    if (!remoteDefaults || (!remoteDefaults.defaultAgent && !remoteDefaults.defaultHomeMode)) {
      return localDefaultSetup
    }
    const mode = remoteDefaults.defaultHomeMode ?? localDefaultSetup.homeMode
    const candidate = remoteDefaults.defaultAgent ?? localDefaultSetup.agent
    if (model.state === 'settled' && candidate) {
      const runnableInMode = botAgentChoices(model, undefined, true, mode)
      if (!runnableInMode.includes(candidate)) {
        return localDefaultSetup
      }
    }
    const sameRemoteAgent = candidate !== undefined && candidate === remoteDefaults.defaultAgent
    return {
      homeMode: candidate && !isBotNativeChatAgent(candidate) ? 'cli' : mode,
      agent: candidate,
      ...(sameRemoteAgent && remoteDefaults.defaultLaunch
        ? { launch: remoteDefaults.defaultLaunch }
        : {}),
      ...(sameRemoteAgent && remoteDefaults.defaultPermissionMode
        ? { permissionMode: remoteDefaults.defaultPermissionMode }
        : {})
    }
  }, [remoteDefaults, localDefaultSetup, model])

  const defaultsForAgent = useCallback(
    (agent: BotAgent): DefaultBotAgentSetup => {
      const configured = resolveConfiguredBotHomeMode(agent, effectiveSettings, model)
      const homeMode: BotHomeMode = !isBotNativeChatAgent(agent)
        ? 'cli'
        : model.state === 'settled' &&
            !choicesForMode(configured).includes(agent) &&
            choicesForMode(configured === 'cli' ? 'ui' : 'cli').includes(agent)
          ? configured === 'cli'
            ? 'ui'
            : 'cli'
          : configured
      return {
        homeMode,
        agent,
        ...resolveBotAgentLaunchDefaults(agent, homeMode, effectiveSettings)
      }
    },
    [effectiveSettings, model, choicesForMode]
  )

  const availabilityFor = useCallback(
    (agent: BotAgent, mode?: BotHomeMode) =>
      botAgentAvailability(agent, model, choicesForMode(mode), mode),
    [model, choicesForMode]
  )

  return {
    model,
    choices,
    uiChoices,
    cliChoices,
    defaultSetup,
    defaultHomeMode: defaultSetup.homeMode,
    defaultAgent: defaultSetup.agent,
    ...(defaultSetup.launch ? { defaultLaunch: defaultSetup.launch } : {}),
    ...(defaultSetup.permissionMode ? { defaultPermissionMode: defaultSetup.permissionMode } : {}),
    choicesForMode,
    availabilityFor,
    defaultsForAgent
  }
}

export function useBotAgentChoices(
  hostId: ExecutionHostId,
  open: boolean,
  current?: BotAgent,
  mode?: BotHomeMode
): BotAgent[] {
  return useBotAgentMenu(hostId, open, current).choicesForMode(mode)
}

/** New bot's menu: on a WSL host, whose install chats offer agents only Windows has, only installed agents. */
export function useNewBotAgentMenu(hostId: ExecutionHostId, open: boolean): BotAgentMenu {
  return useBotAgentMenu(hostId, open, undefined, useWslHostDistro(hostId) !== null)
}
