// The bot's model and effort choices: its computer's model lists for its agent in its folder, the read the
// desktop's Agent and model page makes, through the same shared picker rules.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionModelCatalogResult } from '../../../../src/shared/agent-session/agent-session-wire'
import type { CatalogOption } from '../../../../src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type { AgentPickerModel } from '../../../../src/shared/agent-launch/picker/agent-launch-picker'
import {
  agentPickerEntryOptions,
  agentPickerModels
} from '../../../../src/shared/agent-launch/picker/agent-launch-picker-catalog'
import { isTuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { keptSetupCatalog } from '../../../../src/shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import type { BotLaunch } from '../../../../src/shared/bots/chats/bot-launch'
import { folderWorkspaceKey } from '../../../../src/shared/workspace/identity/workspace-scope'
import { isCodexFastId } from '../../../../src/shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'
import { isFastServiceTier } from '../../../../src/shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { listedModelDescribing } from '../../../../src/shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { codexLaunchOptions } from '../../../../src/shared/native-chat/input/session-options/codex-chat-speed'
import { parseStructuredLaunchSeedOptions } from '../../../../src/shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { usesModelSpecificAcpEfforts } from '../../../../src/shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { callAgentSession } from '../../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'

type EffortOption = CatalogOption & { kind: { type: 'select' } }

export type BotModelChoices = {
  models: AgentPickerModel[]
  /** The model a new chat starts on: the bot's, else the computer's chat default. Undefined when the
   *  listing names no default and nothing was picked. */
  modelId: string | undefined
  model: AgentPickerModel | undefined
  effort: { option: EffortOption; value: string } | undefined
}

// Past the host's own wait for a listing (30 s), so its answer arrives rather than a timeout.
const CATALOG_WAIT_MS = 35_000
const CATALOG_WAITS = 3

export type HostModelChoices = {
  catalog: AgentSessionModelCatalogResult
  /** The computer's chat defaults for this agent in the folder, as a new chat would seed them. */
  seed: Record<string, string> | undefined
  inheritsChatSpeed?: boolean
  refreshing?: boolean
}

async function readHostCatalog(
  client: RpcClient,
  agent: string,
  worktree: string | undefined,
  selectedModel?: string
): Promise<AgentSessionModelCatalogResult> {
  const read = (waitForListing: boolean) =>
    callAgentSession<AgentSessionModelCatalogResult>(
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

async function readHostSeed(client: RpcClient, agent: string, worktree?: string, warm = false) {
  const support = worktree
    ? await callAgentSession<{ seedOptions?: unknown; inheritsChatSpeed?: boolean }>(
        client,
        'agentSession.createSupport',
        { worktree, agent },
        warm ? 2_000 : undefined
      )
    : undefined
  const seed = parseStructuredLaunchSeedOptions(support?.seedOptions)
  const inheritsChatSpeed = support?.inheritsChatSpeed === true
  return { seed: seed && codexLaunchOptions(agent, seed), inheritsChatSpeed }
}

function wasFast({ seed, catalog }: HostModelChoices) {
  const { serviceTier, model } = seed ?? {}
  const rows = catalog.origin === 'unknown' ? [] : catalog.models
  const row = model ? listedModelDescribing(rows, undefined, model) : rows.find((m) => m.isDefault)
  const choice = row?.serviceTiers?.find((item) => item.value === serviceTier)
  return choice ? isFastServiceTier(choice) : isCodexFastId(serviceTier)
}

export function useHostTargetModelChoices(
  client: RpcClient | null,
  online: boolean,
  target: {
    agent: string | null
    worktree: string | undefined
    scopeKey: string
    refreshSeed?: boolean
    pickedModel?: string
    supportsEffortDiscovery?: boolean
  }
): HostModelChoices | null {
  const { agent, worktree, scopeKey: key, pickedModel, refreshSeed } = target
  const supportsEffortDiscovery =
    target.supportsEffortDiscovery === true && agent !== null && usesModelSpecificAcpEfforts(agent)
  // The switch sheet stays mounted. Refresh defaults on open and list again on reconnect.
  const source = useMemo(
    () => ({ client, online, key, agent, worktree }),
    [client, online, key, agent, worktree]
  )
  const refresh = useMemo(() => (refreshSeed ? { source } : null), [refreshSeed, source])
  type Answer = { key: string; refresh: typeof refresh; host: HostModelChoices }
  const [answer, setAnswer] = useState<Answer | null>(null)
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
  type Query = {
    source: typeof source
    listing?: Promise<AgentSessionModelCatalogResult | undefined>
    loading: boolean
    attempted: Set<string>
  }
  const baseStateRef = useRef<Query | null>(null)
  useEffect(() => {
    if (!client || !online || !agent) {
      baseStateRef.current = null
      return
    }
    const previous = baseStateRef.current?.source === source ? baseStateRef.current : null
    if (previous && !refresh) {
      return
    }
    const initialModel = selectedModelRef.current
    const listing =
      previous?.listing ??
      readHostCatalog(client, agent, worktree, initialModel).catch(() => undefined)
    const query: Query = { source, listing, loading: true, attempted: new Set() }
    baseStateRef.current = query
    const request = readHostSeed(client, agent, worktree, !!previous).catch(() => null)
    void request.then(async (defaults) => {
      const publish = (catalog?: AgentSessionModelCatalogResult) => {
        if (baseStateRef.current !== query) {
          return
        }
        setAnswer((held) => {
          const prior = refresh && held?.key === key ? held.host : undefined
          const rows = catalog ?? prior?.catalog
          if (!rows) {
            return held
          }
          const host: HostModelChoices = { seed: undefined, ...(defaults ?? prior), catalog: rows }
          // A failed refresh can't confirm a previous Fast choice.
          if (!defaults && agent === 'codex' && (!prior || wasFast(prior) || wasFast(host))) {
            host.seed = { ...host.seed, serviceTier: 'default', seededSpeed: 'true' }
            host.inheritsChatSpeed = true
          }
          return { key, refresh, host }
        })
      }
      if (refresh && (!previous?.listing || previous.loading)) {
        publish()
      }
      const catalog = await listing
      query.loading = false
      if (!catalog || catalog.origin === 'unknown' || catalog.listingInProgress) {
        query.listing = undefined
      }
      if (catalog) {
        if (initialModel) {
          query.attempted.add(initialModel)
        }
        publish(catalog)
      }
    })
  }, [client, online, agent, worktree, source, key, refresh])
  useEffect(
    () => () => {
      baseStateRef.current = null
    },
    []
  )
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
    if (!baseState || baseState.loading || baseState.attempted.has(demandedModel)) {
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
          held?.key === key ? { ...held, host: { ...held.host, catalog } } : held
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
  const refreshing = refresh !== null && answer?.refresh !== refresh
  return useMemo(() => (host && refreshing ? { ...host, refreshing } : host), [host, refreshing])
}

/** Null until the computer answers, and when it can't; read again when it comes back online. */
export function useBotModelChoices(
  client: RpcClient | null,
  online: boolean,
  bot: { agent: string; folderWorkspaceId: string; launch?: BotLaunch }
): BotModelChoices | null {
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
  if (!host || !isTuiAgent(agent)) {
    return null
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
  const option = agentPickerEntryOptions(entry, modelId, 'chat').find(
    (candidate): candidate is EffortOption =>
      candidate.id === 'effort' && candidate.kind.type === 'select'
  )
  const effort = bot.launch?.model
    ? bot.launch.options?.effort
    : (bot.launch?.options?.effort ?? host.seed?.effort)
  return {
    models,
    modelId,
    model,
    effort: option ? { option, value: effort ?? option.kind.defaultValue } : undefined
  }
}
