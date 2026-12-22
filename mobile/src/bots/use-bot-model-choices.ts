// The bot's model and effort choices: its computer's model lists for its agent in its folder, the read the
// desktop's Agent and model page makes, through the same shared picker rules.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionModelCatalogResult } from '../../../src/shared/agent-session/agent-session-wire'
import type { CatalogOption } from '../../../src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type { AgentPickerModel } from '../../../src/shared/agent-launch/picker/agent-launch-picker'
import {
  agentPickerEntryOptions,
  agentPickerModels
} from '../../../src/shared/agent-launch/picker/agent-launch-picker-catalog'
import { isTuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent-config'
import { keptSetupCatalog } from '../../../src/shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import type { BotLaunch } from '../../../src/shared/bots/bot-launch'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { listedModelDescribing } from '../../../src/shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { parseStructuredLaunchSeedOptions } from '../../../src/shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  independentAgentModelCatalog,
  usesModelSpecificAcpEfforts
} from '../../../src/shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { optionCatalogAgent } from '../../../src/shared/agent-session/options/option-catalog-agent'
import { callAgentSession } from '../session/native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useOptionalRouteCapability } from '../worktree/execution-hosts/use-route-capability'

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
}

async function readHostCatalog(
  client: RpcClient,
  agent: string,
  worktree: string | undefined,
  selectedModel?: string,
  onUsable?: (catalog: AgentSessionModelCatalogResult) => void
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
  // For Claude and Codex the computer marks a default only on a list that is the current account's.
  if (
    catalog.listingInProgress &&
    catalog.origin !== 'unknown' &&
    independentAgentModelCatalog(optionCatalogAgent(agent)) &&
    catalog.models.some((model) => model.isDefault)
  ) {
    onUsable?.(catalog)
  }
  for (let wait = 0; catalog.listingInProgress && wait < CATALOG_WAITS; wait += 1) {
    catalog = await read(true)
  }
  return catalog
}

async function readHostChoices(
  client: RpcClient,
  agent: string,
  worktree: string | undefined,
  selectedModel: string | undefined,
  onUsable: (host: HostModelChoices) => void
): Promise<HostModelChoices> {
  const seeding = (
    worktree
      ? callAgentSession<{ seedOptions?: Record<string, string> }>(
          client,
          'agentSession.createSupport',
          { worktree, agent }
        ).catch(() => undefined)
      : Promise.resolve(undefined)
  ).then((support) => parseStructuredLaunchSeedOptions(support?.seedOptions))
  let landed = false
  const catalog = await readHostCatalog(client, agent, worktree, selectedModel, (usable) => {
    void seeding.then((seed) => {
      if (!landed) {
        onUsable({ catalog: usable, seed })
      }
    })
  })
  const seed = await seeding
  landed = true
  return { catalog, seed }
}

export function useHostTargetModelChoices(
  client: RpcClient | null,
  online: boolean,
  target: {
    agent: string | null
    worktree: string | undefined
    scopeKey: string
    pickedModel?: string
    supportsEffortDiscovery?: boolean
  }
): HostModelChoices | null {
  const { agent, worktree, scopeKey: key, pickedModel } = target
  const supportsEffortDiscovery =
    target.supportsEffortDiscovery === true && agent !== null && usesModelSpecificAcpEfforts(agent)
  const [answer, setAnswer] = useState<{ from: object; host: HostModelChoices | null } | null>(null)
  // Another connection's rows never stand in for this one's.
  const from = useMemo(() => ({ client, key }), [client, key])
  const host = agent && answer?.from === from ? answer.host : null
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
    const showUsable = (usable: HostModelChoices): void => {
      if (live) {
        setAnswer({ from, host: usable })
      }
    }
    void readHostChoices(client, agent, worktree, initialModel, showUsable).then(
      (nextHost) => {
        if (!live) {
          return
        }
        baseState.loading = false
        if (initialModel) {
          baseState.attempted.add(initialModel)
        }
        setAnswer({ from, host: nextHost })
      },
      () => {
        if (!live) {
          return
        }
        baseState.loading = false
        setAnswer((held) => (held?.from === from && held.host ? held : { from, host: null }))
      }
    )
    return () => {
      live = false
    }
  }, [client, online, agent, worktree, from])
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
          held?.from === from && held.host ? { from, host: { ...held.host, catalog } } : held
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
  }, [client, online, agent, worktree, from, demandedModel, host])
  return host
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
