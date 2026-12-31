// The bot's model and effort choices: its computer's model lists for its agent in its folder, the read the
// desktop's Agent and model page makes, through the same shared picker rules.
import { useEffect, useRef, useState } from 'react'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import type { CatalogOption } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type { AgentPickerModel } from '#shared/agent-launch/picker/agent-launch-picker'
import {
  agentPickerEntryOptions,
  agentPickerModels
} from '#shared/agent-launch/picker/agent-launch-picker-catalog'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { keptSetupCatalog } from '#shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import type { BotLaunch } from '#shared/bots/chats/bot-launch'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { listedModelDescribing } from '#shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import type { ModelListDemand } from '#shared/native-chat/input/native-chat-session-options'
import { parseStructuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import {
  ULTRACODE_EFFORT,
  ULTRACODE_EFFORT_LEVEL
} from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { usesModelSpecificAcpEfforts } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { codexLaunchOptions } from '#shared/native-chat/input/session-options/codex-chat-speed'
import { callAgentSession } from '../../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'

type EffortOption = CatalogOption & { kind: { type: 'select' } }

type BotModelChoices = {
  models: AgentPickerModel[]
  /** The model a new chat starts on: the bot's, else the computer's chat default. Undefined when the
   *  listing names no default and nothing was picked. */
  modelId: string | undefined
  model: AgentPickerModel | undefined
  effort: { option: EffortOption; value: string } | undefined
  /** Whether Ultracode is on; undefined where the model or its computer doesn't offer it. */
  ultracode: boolean | undefined
}

// Past the host's own wait for a listing (30 s), so its answer arrives rather than a timeout.
const CATALOG_WAIT_MS = 35_000
const CATALOG_WAITS = 3

export type HostModelChoices = {
  catalog: AgentSessionModelCatalogResult
  /** The computer's chat defaults for this agent in the folder, as a new chat would seed them. */
  seed: Record<string, string> | undefined
  inheritsChatSpeed?: boolean
}

async function readHostCatalog(
  client: RpcClient,
  agent: string,
  worktree: string | undefined,
  selectedModel?: string
): Promise<AgentSessionModelCatalogResult> {
  const read = (waitForListing: boolean) =>
    callAgentSession(
      client,
      'agentSession.modelCatalog',
      {
        agent,
        ...(worktree ? { worktree } : {}),
        ...(selectedModel ? { selectedModel } : {}),
        ...(waitForListing ? { waitForListing } : {})
      },
      CATALOG_WAIT_MS
    )
  // A listing still running answers when it lands, as the desktop's picker waits for it.
  let catalog = await read(false)
  for (let wait = 0; catalog.listingInProgress && wait < CATALOG_WAITS; wait += 1) {
    catalog = await read(true)
  }
  return catalog
}

async function readHostChoices(
  client: RpcClient,
  agent: string,
  worktree: string | undefined,
  selectedModel?: string,
  catalogOnly?: boolean
): Promise<HostModelChoices> {
  const [catalog, support] = await Promise.all([
    readHostCatalog(client, agent, worktree, selectedModel),
    worktree && !catalogOnly
      ? callAgentSession(client, 'agentSession.createSupport', { worktree, agent }).catch(
          () => undefined
        )
      : Promise.resolve(undefined)
  ])
  const seed = parseStructuredLaunchSeedOptions(support?.seedOptions)
  const inheritsChatSpeed = support?.inheritsChatSpeed === true
  return { catalog, seed: seed && codexLaunchOptions(agent, seed), inheritsChatSpeed }
}

export function useHostTargetModelChoices(
  client: RpcClient | null,
  online: boolean,
  target: {
    agent: string | null
    worktree: string | undefined
    scopeKey: string
    pickedModel?: string
    catalogOnly?: boolean
    supportsEffortDiscovery?: boolean
    /** Each new one reads the lists again. */
    demand?: ModelListDemand
  }
): HostModelChoices | null {
  const { agent, worktree, scopeKey: key, pickedModel, catalogOnly, demand } = target
  const supportsEffortDiscovery =
    target.supportsEffortDiscovery === true && agent !== null && usesModelSpecificAcpEfforts(agent)
  const [answer, setAnswer] = useState<{ key: string; host: HostModelChoices | null } | null>(null)
  const host = agent && answer?.key === key ? answer.host : null
  const activeModel =
    pickedModel ??
    host?.seed?.model ??
    (host && host.catalog.origin !== 'unknown'
      ? host.catalog.models.find((m) => m.isDefault)?.id
      : undefined)
  const initialSelectedModel = supportsEffortDiscovery ? activeModel : undefined
  const selectedModelRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    selectedModelRef.current = initialSelectedModel
  }, [initialSelectedModel])
  const toldDemand = useRef<ModelListDemand>(undefined)
  const baseStateRef = useRef<{ loading: boolean; attempted: Set<string> }>({
    loading: false,
    attempted: new Set()
  })
  useEffect(() => {
    if (!client || !online || !agent) {
      return
    }
    let live = true
    const baseState = { loading: true, attempted: new Set<string>() }
    baseStateRef.current = baseState
    const initialModel = selectedModelRef.current
    // A reconnect reads again for the same demand, which was told already.
    const listed = (): void => {
      if (demand && toldDemand.current !== demand) {
        toldDemand.current = demand
        demand.onListed?.()
      }
    }
    void readHostChoices(client, agent, worktree, initialModel, catalogOnly).then(
      (nextHost) => {
        if (!live) {
          return
        }
        baseState.loading = false
        if (initialModel) {
          baseState.attempted.add(initialModel)
        }
        setAnswer({ key, host: nextHost })
        listed()
      },
      () => {
        if (!live) {
          return
        }
        baseState.loading = false
        setAnswer((held) => (held?.key === key && held.host ? held : { key, host: null }))
        listed()
      }
    )
    return () => {
      live = false
    }
  }, [client, online, agent, worktree, key, catalogOnly, demand])
  const demandedModel =
    supportsEffortDiscovery &&
    activeModel &&
    host &&
    host.catalog.origin !== 'unknown' &&
    host.catalog.models.some((row) => row.id === activeModel && row.effortsKnown === false)
      ? activeModel
      : undefined
  useEffect(() => {
    if (!client || !online || !agent || !demandedModel || !host) {
      return
    }
    const baseState = baseStateRef.current
    if (baseState.loading || baseState.attempted.has(demandedModel)) {
      return
    }
    let live = true
    void readHostCatalog(client, agent, worktree, demandedModel).then(
      (catalog) => {
        if (!live) {
          return
        }
        baseState.attempted.add(demandedModel)
        if (catalog.origin === 'unknown') {
          return
        }
        setAnswer((held) =>
          held?.key === key && held.host ? { key, host: { ...held.host, catalog } } : held
        )
      },
      () => {
        if (live) {
          baseState.attempted.add(demandedModel)
        }
      }
    )
    return () => {
      live = false
    }
  }, [client, online, agent, worktree, key, demandedModel, host])
  return host
}

/** Null until the computer answers, and when it can't; read again when it comes back online. */
export function useBotModelChoices(
  client: RpcClient | null,
  online: boolean,
  bot: { agent: string; folderWorkspaceId: string; launch?: BotLaunch }
): BotModelChoices | null {
  const t = useMobileTranslation()
  const { agent, folderWorkspaceId } = bot
  const canDiscoverEfforts = useOptionalRouteCapability(
    AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY
  )
  const host = useHostTargetModelChoices(client, online, {
    agent,
    worktree: `id:${folderWorkspaceKey(folderWorkspaceId)}`,
    scopeKey: `${agent}\n${folderWorkspaceId}`,
    pickedModel: bot.launch?.model,
    supportsEffortDiscovery: canDiscoverEfforts
  })
  if (!host) {
    return null
  }
  if (!isTuiAgent(agent)) {
    const models: AgentPickerModel[] = host.catalog.origin === 'unknown' ? [] : host.catalog.models
    const modelId =
      bot.launch?.model ?? host.seed?.model ?? models.find((model) => model.isDefault)?.id
    const model = modelId ? listedModelDescribing(models, undefined, modelId) : undefined
    const efforts = model?.efforts ?? []
    const effort = bot.launch?.model
      ? bot.launch.options?.effort
      : (bot.launch?.options?.effort ?? host.seed?.effort)
    const effortOption: EffortOption | undefined =
      efforts.length > 0
        ? {
            id: 'effort',
            label: t('bots.settingsView.effort', 'Effort'),
            kind: {
              type: 'select',
              defaultValue: model?.defaultEffort ?? efforts[0]!.value,
              choices: efforts
            },
            apply: {}
          }
        : undefined
    return {
      models,
      modelId,
      model,
      effort: effortOption
        ? { option: effortOption, value: effort ?? effortOption.kind.defaultValue }
        : undefined,
      ultracode: undefined
    }
  }
  const entry = {
    agent,
    catalog: keptSetupCatalog(agent, host.catalog),
    defaultSurface: 'chat' as const,
    coherentCatalog: true,
    terminal: {}
  }
  // The bot's own picks over the chat defaults, as a new chat of the bot seeds them.
  const models = agentPickerModels(entry, 'chat')
  const modelId =
    bot.launch?.model ?? host.seed?.model ?? models.find((model) => model.isDefault)?.id
  const model = modelId ? listedModelDescribing(models, undefined, modelId) : undefined
  const options = agentPickerEntryOptions(entry, modelId, 'chat')
  const option = options.find(
    (candidate): candidate is EffortOption =>
      candidate.id === 'effort' && candidate.kind.type === 'select'
  )
  const picked = (id: string): string | undefined =>
    bot.launch?.model ? bot.launch.options?.[id] : (bot.launch?.options?.[id] ?? host.seed?.[id])
  const offersUltracode = options.some(({ id }) => id === 'ultracode')
  const saved = picked('effort')
  // A bot saved before Ultracode was a setting of its own holds it as the level.
  const effort = offersUltracode && saved === ULTRACODE_EFFORT ? ULTRACODE_EFFORT_LEVEL : saved
  return {
    models,
    modelId,
    model,
    effort: option ? { option, value: effort ?? option.kind.defaultValue } : undefined,
    ultracode: offersUltracode
      ? (picked('ultracode') ?? String(saved === ULTRACODE_EFFORT)) === 'true'
      : undefined
  }
}
