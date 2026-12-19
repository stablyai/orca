import {
  savedEffectiveServiceTier,
  STANDARD_SERVICE_TIER
} from '../../../../../../../shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'
import { codexFastServiceTier } from '../../../../../../codex/structured/catalog/codex-structured-service-tier'
import type { StructuredAgentSessionAdapter } from '../../../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { Bot } from '../../../../../../../shared/bot-types'
import type { AgentSessionRecord } from '../../../../../../../shared/agent-session/lifecycle/agent-session-record'
import { botOfHomeWorkspace } from '../../../../../../../shared/bots/bot-homes'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botEffectiveLaunchOptions } from '../../../../../../bots/bot-start-options'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { TaskRow } from '../../../../../orchestration/db/orchestration-records'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { WorkerStartInput } from './worker-start-input'
import { withRetryWorkerLaunchDefaults } from './worker-retry-launch-defaults'

export async function workerDefaults(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  task: Pick<TaskRow, 'id'> | undefined,
  params: WorkerStartInput,
  caller: OrchestrationEntryCaller | undefined
): Promise<WorkerStartInput> {
  const defaults = await withRetryWorkerLaunchDefaults(runtime, db, task?.id, params)
  return params.on ? withBotWorkerDefaults(runtime, defaults, caller) : defaults
}

export function withBotWorkerDefaults(
  runtime: {
    bots?: {
      enabled: () => boolean
      list: () => readonly Pick<Bot, 'folderWorkspaceId' | 'agent' | 'launch'>[]
    }
    requireStore: () => { getSettings: () => Parameters<typeof botEffectiveLaunchOptions>[0] }
  },
  params: WorkerStartInput,
  caller: OrchestrationEntryCaller | undefined,
  readParent: (
    id: string
  ) => Pick<AgentSessionRecord, 'provider' | 'options'> | null | undefined = (id) =>
    getStructuredAgentSessionHost()?.deps.store.getRecord(id)
): WorkerStartInput {
  const session = sessionCallerOf(caller)
  if (
    !session ||
    params.terminal ||
    params.retryOf ||
    params.model !== undefined ||
    !runtime.bots?.enabled?.()
  ) {
    return params
  }
  const bot = botOfHomeWorkspace(runtime.bots.list(), session.workspaceId)
  if (!bot) {
    return params
  }
  const parent = readParent(session.sessionId)
  if (params.agent !== (parent?.provider ?? bot.agent)) {
    return params
  }
  const selection = parent?.options?.model
    ? parent.options
    : {
        ...(params.agent === bot.agent
          ? botEffectiveLaunchOptions(runtime.requireStore().getSettings(), bot)
          : {}),
        ...parent?.options
      }
  // An inherited effort must have a model before it can become a launch preference.
  return selection.model
    ? {
        ...params,
        model: selection.model,
        effort: params.effort ?? selection.effort,
        // Dropping the model would also drop any explicitly requested effort.
        inheritedLaunchPreferences: params.effort === undefined
      }
    : params
}

export function coordinatorCodexWorkerTier(
  params: WorkerStartInput,
  caller: OrchestrationEntryCaller | undefined,
  host: {
    deps: {
      store: { getRecord: (id: string) => Pick<AgentSessionRecord, 'provider' | 'options'> | null }
      adapter: Pick<StructuredAgentSessionAdapter, 'projectOptions'>
      modelCatalog?: Pick<NonNullable<StructuredAgentSessionHost['deps']['modelCatalog']>, 'peek'>
    }
  } | null = getStructuredAgentSessionHost()
): string | undefined {
  const session = sessionCallerOf(caller)
  if (!session || params.agent !== 'codex' || params.terminal || params.retryOf || !host) {
    return undefined
  }
  const record = host.deps.store.getRecord(session.sessionId)
  if (record?.provider !== 'codex') {
    return undefined
  }
  const options = record.options ?? {}
  if (!options.serviceTier && options.fastMode !== 'true') {
    return STANDARD_SERVICE_TIER
  }
  const projected = host.deps.adapter.projectOptions?.(session.sessionId, options)
  const models =
    projected?.models ?? host.deps.modelCatalog?.peek(session.sessionId, true)?.models ?? []
  return (
    projected?.options.serviceTier ??
    savedEffectiveServiceTier(options, models) ??
    codexFastServiceTier(models.find((model) => model.id === options.model)) ??
    'fast'
  )
}
