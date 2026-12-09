// The bot's model and effort choices: its computer's model lists for its agent in its folder, the read the
// desktop's Agent and model page makes, through the same shared picker rules.
import { useEffect, useRef, useState } from 'react'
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
import { usesModelSpecificAcpEfforts } from '../../../src/shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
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

type HostChoices = {
  catalog: AgentSessionModelCatalogResult
  /** The computer's chat defaults for this agent in the folder, as a new chat would seed them. */
  seed: Record<string, string> | undefined
}

async function readHostCatalog(
  client: RpcClient,
  agent: string,
  folderWorkspaceId: string,
  selectedModel?: string
): Promise<AgentSessionModelCatalogResult> {
  const worktree = `id:${folderWorkspaceKey(folderWorkspaceId)}`
  const read = (waitForListing: boolean) =>
    callAgentSession<AgentSessionModelCatalogResult>(
      client,
      'agentSession.modelCatalog',
      {
        agent,
        worktree,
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
  folderWorkspaceId: string,
  selectedModel?: string
): Promise<HostChoices> {
  const worktree = `id:${folderWorkspaceKey(folderWorkspaceId)}`
  const [catalog, support] = await Promise.all([
    readHostCatalog(client, agent, folderWorkspaceId, selectedModel),
    callAgentSession<{ seedOptions?: Record<string, string> }>(
      client,
      'agentSession.createSupport',
      { worktree, agent }
    ).catch(() => undefined)
  ])
  return { catalog, seed: parseStructuredLaunchSeedOptions(support?.seedOptions) }
}

/** Null until the computer answers, and when it can't; read again when it comes back online. */
export function useBotModelChoices(
  client: RpcClient | null,
  online: boolean,
  bot: { agent: string; folderWorkspaceId: string; launch?: BotLaunch; hermesProfile?: string }
): BotModelChoices | null {
  const { agent, folderWorkspaceId } = bot
  const canDiscoverEfforts = useOptionalRouteCapability(
    AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY
  )
  const supportsEffortDiscovery = canDiscoverEfforts && usesModelSpecificAcpEfforts(agent)
  const [answer, setAnswer] = useState<{ key: string; host: HostChoices | null } | null>(null)
  const key = JSON.stringify([agent, folderWorkspaceId, bot.hermesProfile])
  const host = answer?.key === key ? answer.host : null
  const activeModel =
    bot.launch?.model ??
    host?.seed?.model ??
    (host && host.catalog.origin !== 'unknown'
      ? host.catalog.models.find((model) => model.isDefault)?.id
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
    if (!client || !online) {
      return
    }
    let live = true
    const baseState = { loading: true, attempted: new Set<string>() }
    baseStateRef.current = baseState
    const initialModel = selectedModelRef.current
    void readHostChoices(client, agent, folderWorkspaceId, initialModel).then(
      (nextHost) => {
        if (!live) {
          return
        }
        baseState.loading = false
        if (initialModel) {
          baseState.attempted.add(initialModel)
        }
        setAnswer({ key, host: nextHost })
      },
      () => {
        if (!live) {
          return
        }
        baseState.loading = false
        setAnswer((held) => (held?.key === key && held.host ? held : { key, host: null }))
      }
    )
    return () => {
      live = false
    }
  }, [client, online, agent, folderWorkspaceId, key])
  const demandedModel =
    supportsEffortDiscovery &&
    activeModel &&
    host &&
    host.catalog.origin !== 'unknown' &&
    host.catalog.models.some((row) => row.id === activeModel && row.effortsKnown === false)
      ? activeModel
      : undefined
  useEffect(() => {
    if (!client || !online || !demandedModel || !host) {
      return
    }
    const baseState = baseStateRef.current
    if (baseState.loading || baseState.attempted.has(demandedModel)) {
      return
    }
    let live = true
    void readHostCatalog(client, agent, folderWorkspaceId, demandedModel).then(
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
  }, [client, online, agent, folderWorkspaceId, key, demandedModel, host])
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
  const listed = agentPickerModels(entry, 'chat')
  const modelId =
    bot.launch?.model ?? host.seed?.model ?? listed.find((model) => model.isDefault)?.id
  const models = listed.filter((model) => !model.hidden || model.id === modelId)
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
