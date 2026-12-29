import { flushPendingModelChange } from '../operations/structured-agent-session-target-selection'
import { COPILOT_LAUNCH_SPEC } from '../../../copilot/copilot-acp-launch-spec'
import { KIRO_LAUNCH_SPEC } from '../../../kiro/kiro-acp-launch-spec'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentSessionOptionsReplacement } from '#shared/agent-session/options/protocol/agent-session-options-replacement'
import type { AgentModelCatalogReadParams } from '../../agent-model-catalog/agent-model-catalog-service-contract'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import { CODEX_STRUCTURED_AGENT as CODEX } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { CLAUDE_STRUCTURED_AGENT as CLAUDE } from '../../../claude/structured/claude-structured-agent-definition'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/acp/antigravity-acp-launch-spec'
import {
  type AtRestAgentSessionOptionsReplacement,
  replaceAgentSessionRecordOptions,
  replaceAtRestAgentSessionOptionsBatch
} from '../../../runtime/agent-session/records/agent-session-record-options'
import { applyStructuredAgentSessionLaunchOptionsBatch } from './structured-agent-session-launch-options'
import { acpStructuredAgentDefinition } from '../../../acp/session/acp-structured-agent-definitions'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'

const firstId = 'chat-1'
const acp = acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC)
const defs: Record<string, typeof acp> = {
  codex: CODEX,
  claude: CLAUDE,
  kiro: acpStructuredAgentDefinition(KIRO_LAUNCH_SPEC),
  copilot: acpStructuredAgentDefinition(COPILOT_LAUNCH_SPEC)
}
export function launchSyncHarness(
  provider: string,
  initialOptions: Record<string, string>,
  read: (params: AgentModelCatalogReadParams) => AgentSessionModelCatalogResult
) {
  const released = { claimStatus: 'released', ownerProcess: null } as const
  const lease = agentSessionLeaseFixture({ sessionId: firstId, ...released })
  const record = { ...agentSessionRecordFixture(lease), provider, options: initialOptions }
  const records = new Map<string, AgentSessionRecord>([[firstId, record]])
  const definition = defs[provider] ?? acp
  const store = {
    deletedChats: { hasSession: () => false },
    isSessionUnreadable: () => false,
    getConversation: (id: string) => records.get(id),
    getRecord: (id: string) => records.get(id) ?? null,
    replaceSessionOptions: async (patch: AgentSessionOptionsReplacement) => {
      const next = replaceAgentSessionRecordOptions(records.get(patch.sessionId)!, patch)
      records.set(patch.sessionId, next)
      return next
    },
    replaceAtRestOptions: async (batch: AtRestAgentSessionOptionsReplacement[]) =>
      replaceAtRestAgentSessionOptionsBatch(records, batch)
  }
  const operations: Promise<unknown>[] = []
  const context = {
    clientDelivery: { subscribers: { publish: () => {} } },
    trackProviderOperation: (op: Promise<unknown>) => operations.push(op),
    deps: {
      store,
      adapter: {},
      agents: { definition: () => definition },
      logger: { warn: () => {}, error: () => {} },
      launchAccountHome: async () => ({ variable: 'GEMINI_HOME', path: '/fixture/next' }),
      modelCatalog: {
        prepareSaved: async (params: AgentModelCatalogReadParams) => read(params),
        read: async (params: AgentModelCatalogReadParams) =>
          provider === 'codex' && params.verifiedOnly ? { origin: 'unknown' } : read(params)
      }
    },
    sessions: new Map(),
    startFlights: new Map(),
    serialize: <T>(_id: string, fn: () => Promise<T>) => fn(),
    now: () => 42,
    publishRecordNotes: () => {}
  }
  type Host = Parameters<typeof applyStructuredAgentSessionLaunchOptionsBatch>[0] &
    Parameters<typeof flushPendingModelChange>[0]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host context for launch-options sync.
  const host = context as unknown as Host
  const clear = (options: Record<string, string> = {}, editedKeys?: string[]) =>
    applyStructuredAgentSessionLaunchOptionsBatch(host, [...records.keys()], {
      provider,
      ...(editedKeys ? { editedKeys } : { previousOptions: initialOptions }),
      options,
      changedBy: { at: 42, via: 'settings' }
    })

  const notices: unknown[] = []
  const journal = {
    readWork: async () => ({ state: { activeTurn: null } }),
    queuedMessages: { list: async () => [] },
    reads: {
      input: async () => null,
      continuationContext: async () => ({ hasConversationHistory: true }),
      itemBody: async () => null
    },
    appendItem: async (_id: unknown, body: unknown) => notices.push(body)
  }
  const session = { journal, child: { phase: 'ready' } }

  const load = () => context.sessions.set(firstId, session)
  const flush = async () => {
    load()
    await flushPendingModelChange(host, firstId, host.sessions.get(firstId)!, records.get(firstId)!)
    return notices
  }
  return { ...context, records, clear, operations, load, flush }
}
