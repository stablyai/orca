import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { isNativeChatAgent } from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { getAgentSessionOptionLaunchCatalog } from '../../../../shared/agent-session/options/agent-session-option-catalog'
import type { CatalogOption } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import { modelMenuOptions } from '../../../../shared/agent-session/options/view/model-menu-options'
import { structuredModelEfforts } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { checkAgentLaunchModelPreferences } from '../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import {
  PLUGIN_AGENT_MODEL_DESCRIPTION_MAX_LENGTH,
  PLUGIN_AGENT_MODEL_EFFORT_DESCRIPTION_MAX_LENGTH,
  PLUGIN_AGENT_MODEL_LIST_LIMIT,
  pluginAgentSchema
} from '../../../../shared/plugins/workers/plugin-host-api-agent-methods'
import type { PluginHostResult } from '../../../../shared/plugins/workers/plugin-host-api'
import { PluginHostCallError, PluginRuntimeCallError } from './plugin-host-call-scope'
import type { PluginHostServices } from './plugin-host-method-bindings'
import {
  pluginHostRpc as rpc,
  pluginWorkspaceSelector as workspaceSelector
} from './plugin-host-runtime-call'

const workspaceAnswer = lazyZodSchema(() =>
  z.object({
    worktree: z.object({
      id: z.string(),
      hostId: z.string().nullable().optional()
    })
  })
)
const installedAgentsAnswer = lazyZodSchema(() =>
  z.object({
    agents: z.array(pluginAgentSchema),
    settings: z
      .object({
        disabledTuiAgents: z.array(pluginAgentSchema).optional(),
        defaultTuiAgent: z.string().nullable().optional()
      })
      .nullable()
      .optional()
  })
)

const modelChoiceAnswer = lazyZodSchema(() =>
  z.looseObject({
    value: z.string(),
    label: z.string(),
    shortLabel: z.string().optional(),
    description: z.string().optional(),
    legacy: z.literal(true).optional(),
    hidden: z.literal(true).optional()
  })
)
const modelAnswer = lazyZodSchema(() =>
  z.looseObject({
    resolvedModel: z.string().nullable().optional(),
    effortsKnown: z.literal(false).optional(),
    id: z.string(),
    label: z.string(),
    description: z.string().optional(),
    isDefault: z.boolean(),
    defaultEffort: z.string().optional(),
    declaredDefaultEffort: z.string().nullable().optional(),
    efforts: z.array(modelChoiceAnswer),
    chatEfforts: z.array(modelChoiceAnswer).optional(),
    supportsFastMode: z.boolean().optional(),
    defaultFastMode: z.boolean().optional(),
    supportsAutoMode: z.boolean().optional(),
    serviceTiers: z.array(modelChoiceAnswer).optional()
  })
)
const modelCatalogAnswer = lazyZodSchema(() =>
  z.intersection(
    z.looseObject({
      listingInProgress: z.literal(true).optional(),
      waitExpired: z.literal(true).optional(),
      unavailable: z.unknown().optional(),
      fastModeSupport: z
        .object({ supported: z.boolean(), reason: z.string().optional() })
        .optional()
    }),
    z.union([
      z.looseObject({ origin: z.literal('unknown') }),
      z.looseObject({
        origin: z.enum(['live-session', 'probe']),
        models: z.array(modelAnswer),
        fetchedAt: z.number(),
        listingNamesConfiguredModel: z.boolean().optional(),
        defaultHoldsInEveryWorkspace: z.literal(true).optional(),
        modelsDifferByWorkspace: z.literal(true).optional()
      })
    ])
  )
)

async function workspaceTarget(
  services: PluginHostServices,
  workspaceId: string,
  signal?: AbortSignal
) {
  const answer = workspaceAnswer.parse(
    await rpc(services)(
      'worktree.show',
      { worktree: workspaceSelector(workspaceId), matchFolderWorkspaces: true },
      signal ? { signal } : {}
    )
  ).worktree
  return {
    worktreeId: answer.id,
    ...(answer.hostId ? { worktreeHostId: answer.hostId } : {})
  }
}

async function installedAgents(
  services: PluginHostServices,
  workspaceId: string,
  signal?: AbortSignal
) {
  const target = await workspaceTarget(services, workspaceId, signal)
  const answer = installedAgentsAnswer.parse(
    await rpc(services)('preflight.installedAgents', target, signal ? { signal } : {})
  )
  const disabled = new Set(answer.settings?.disabledTuiAgents ?? [])
  return {
    target,
    agents: answer.agents.filter((agent) => !disabled.has(agent)),
    defaultAgent: answer.settings?.defaultTuiAgent ?? null
  }
}

function hasEffort(option: CatalogOption): boolean {
  return option.id === 'effort' && option.kind.type === 'select' && option.kind.choices.length > 0
}

function launchCapabilities(
  agent: TuiAgent
): PluginHostResult<'agents.catalog'>['agents'][number]['launch'] {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  const supported = catalog?.supportsWorkerLaunchPreferences === true
  const terminal = supported && Boolean(catalog?.modelApply.launchArgs)
  const chat = supported && isNativeChatAgent(agent)
  return {
    surfaces: isNativeChatAgent(agent) ? ['chat', 'terminal'] : ['terminal'],
    model: terminal && chat ? 'both' : terminal ? 'terminal' : chat ? 'chat' : 'none',
    effort:
      supported &&
      Boolean(
        catalog?.models.some((model) => model.options.some(hasEffort)) ||
        catalog?.unknownModelOptions?.some(hasEffort)
      ),
    modelCatalog: chat ? 'dynamic' : supported && catalog?.models.length ? 'static' : 'none'
  }
}

export async function readPluginAgentsCatalog(
  services: PluginHostServices,
  workspaceId: string,
  signal?: AbortSignal
): Promise<PluginHostResult<'agents.catalog'>> {
  const { agents, defaultAgent } = await installedAgents(services, workspaceId, signal)
  return {
    agents: agents.map((id) => ({
      id,
      name: TUI_AGENT_DISPLAY_NAMES[id] ?? id,
      default: defaultAgent === id,
      launch: launchCapabilities(id)
    }))
  }
}

function publicDescription(description: string | undefined, maxLength: number) {
  return description && description.length <= maxLength ? { description } : {}
}

function terminalLaunchEfforts(
  agent: TuiAgent,
  modelId: string,
  efforts: readonly { value: string; label: string; description?: string }[]
) {
  return efforts.filter(
    (effort) =>
      !(
        'refusal' in
        checkAgentLaunchModelPreferences({
          agent,
          surface: 'terminal',
          model: modelId,
          effort: effort.value,
          openCodeModelLaunchSupported: true
        })
      )
  )
}

function publicModel(model: {
  id: string
  label: string
  description?: string
  isDefault: boolean
  defaultEffort?: string
  efforts: readonly { value: string; label: string; description?: string }[]
}) {
  return {
    id: model.id,
    label: model.label,
    ...publicDescription(model.description, PLUGIN_AGENT_MODEL_DESCRIPTION_MAX_LENGTH),
    isDefault: model.isDefault,
    ...(model.defaultEffort ? { defaultEffort: model.defaultEffort } : {}),
    efforts: model.efforts.map((effort) => ({
      value: effort.value,
      label: effort.label,
      ...publicDescription(effort.description, PLUGIN_AGENT_MODEL_EFFORT_DESCRIPTION_MAX_LENGTH)
    }))
  }
}

export async function readPluginAgentModels(
  services: PluginHostServices,
  workspaceId: string,
  agent: TuiAgent,
  surface: 'chat' | 'terminal',
  signal?: AbortSignal
): Promise<PluginHostResult<'agents.models'>> {
  const seed = getAgentSessionOptionLaunchCatalog(agent)
  const surfaceSupported =
    surface === 'terminal' ? Boolean(seed?.modelApply.launchArgs) : isNativeChatAgent(agent)
  if (!seed?.supportsWorkerLaunchPreferences || !surfaceSupported) {
    throw new PluginHostCallError(
      'action_failed',
      `agent ${agent} does not support launch-time model selection on ${surface === 'terminal' ? 'a terminal' : 'chat'}`
    )
  }
  const installed = await installedAgents(services, workspaceId, signal)
  if (!installed.agents.includes(agent)) {
    throw new PluginHostCallError('action_failed', `agent ${agent} is not installed on this host`)
  }

  let answer: AgentSessionModelCatalogResult | undefined
  if (isNativeChatAgent(agent)) {
    try {
      const raw = modelCatalogAnswer.parse(
        await rpc(services)(
          'preflight.agentModels',
          { agent, ...installed.target },
          signal ? { signal } : {}
        )
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema checks every field modelMenuOptions reads; the runtime answer is same-version Orca data.
      answer = raw as AgentSessionModelCatalogResult
    } catch (error) {
      if (!(error instanceof PluginRuntimeCallError)) {
        throw error
      }
      // Static rows remain useful when a host cannot answer provider discovery.
      answer = undefined
    }
  }
  const menu = modelMenuOptions(answer, {
    agent,
    surface,
    seed,
    newLaunch: true,
    seedsModel: true
  })
  const rows = menu.rows.slice(0, PLUGIN_AGENT_MODEL_LIST_LIMIT).map((model) => {
    const efforts =
      surface === 'chat'
        ? structuredModelEfforts(model)
        : terminalLaunchEfforts(agent, model.id, model.efforts)
    return publicModel({ ...model, efforts })
  })
  const status =
    menu.status === 'listed' || menu.status === 'listing' ? menu.status : ('builtin' as const)
  return {
    agent,
    status,
    models: rows,
    truncated: menu.rows.length > PLUGIN_AGENT_MODEL_LIST_LIMIT
  }
}
