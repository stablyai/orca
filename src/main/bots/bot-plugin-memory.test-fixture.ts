import { vi } from 'vitest'
import { connectorAskerPrompt } from '../../shared/connector-asker-prompt'
import type { ConnectorAsker } from '../../shared/connector-asker-contract'
import { storedConnectorAsker } from '../../shared/connector-message-asker'
import type { Bot } from '../../shared/bot-types'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { TurnEndedRows } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { PluginService } from '../plugins/plugin-service'
import { setPluginServiceForRpc } from '../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { BotTurnContext } from './bot-turn-context-types'
import type { BotMemoryChatScope } from '../../shared/bots/bot-memory-chat-scope'

export const PLUGIN_KEY = 'acme.memory'

export const PRIVATE_SCOPE: BotMemoryChatScope = {
  chatVisibility: 'private-home',
  isSharedChannel: false,
  requesterId: 'owner',
  isOwnerRequester: true,
  personalMemoryAllowed: true
}
export const privateScope = () => PRIVATE_SCOPE
export const SHARED_SCOPE: BotMemoryChatScope = {
  chatVisibility: 'shared-channel',
  isSharedChannel: true,
  externalWorkspaceId: 'T1',
  externalChannelId: 'C1',
  requesterId: 'U2',
  isOwnerRequester: false,
  personalMemoryAllowed: false
}
export const NON_OWNER_SCOPE: BotMemoryChatScope = {
  chatVisibility: 'non-owner',
  isSharedChannel: false,
  requesterId: 'U2',
  isOwnerRequester: false,
  personalMemoryAllowed: false
}

export type MemoryTurn = (
  phase: 'beforeTurn' | 'afterTurn',
  botId: string,
  text: string,
  timeoutMs: number,
  chatScope?: BotMemoryChatScope
) => Promise<{ status: 'unhandled' } | { status: 'handled'; note: string | null }>

export function asBotTurnContext(value: object): BotTurnContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the context methods the wrapper calls.
  return value as unknown as BotTurnContext
}

export function asBot(value: object): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bot double provides only private-chat fields.
  return value as unknown as Bot
}

function asPluginService(value: object): PluginService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: service double provides only plugin lookup and worker acquisition.
  return value as unknown as PluginService
}

export function memberAsker(text: string, overrides: Partial<ConnectorAsker> = {}): ConnectorAsker {
  return {
    userId: 'U2',
    name: 'Mia',
    role: 'member',
    place: { kind: 'public_channel', id: 'C1' },
    text,
    context: [],
    ...overrides
  }
}

export function ownerAsker(text: string, overrides: Partial<ConnectorAsker> = {}): ConnectorAsker {
  return {
    userId: 'U1',
    name: 'Owner',
    role: 'owner',
    place: { kind: 'public_channel', id: 'C1' },
    text,
    context: [],
    ...overrides
  }
}

export function connectorMessage(asker: ConnectorAsker, note?: string): AgentJournalMessageItem {
  const prompt = connectorAskerPrompt('slack', asker, note)
  const stored = storedConnectorAsker('slack', asker)
  if (!stored) {
    throw new Error('test asker is not storable')
  }
  return {
    kind: 'message',
    role: 'user',
    origin: 'connector',
    asker: stored,
    quoted: prompt.quoted,
    blocks: [{ type: 'text', text: prompt.text }]
  }
}

export function asMessage(text: string): AgentJournalMessageItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host-typed message double.
  return {
    kind: 'message',
    role: 'user',
    typedBy: { by: 'host' },
    blocks: [{ type: 'text', text }]
  } as unknown as AgentJournalMessageItem
}

export function rowsFor(
  turnId: string,
  clientMessageId: string,
  text: string,
  message: AgentJournalMessageItem = asMessage(text)
): TurnEndedRows {
  const openerId = agentJournalSubmissionKey(clientMessageId)
  const rows = {
    items: [
      { itemId: openerId, sequence: 1, body: message },
      {
        itemId: `row-${turnId}`,
        sequence: 2,
        body: { kind: 'turn', turnId, state: 'completed', userItemId: openerId }
      }
    ],
    openerIds: new Map()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal journal rows for opener resolution.
  return rows as unknown as TurnEndedRows
}

export function setupService(
  memoryTurn: MemoryTurn,
  ensure?: (worker: unknown) => Promise<unknown>,
  manifest: Record<string, unknown> = {}
) {
  const worker = { memoryTurn }
  const plugin = {
    manifest: {
      manifestVersion: 2,
      execution: 'trusted-worker',
      botMemoryProvider: true,
      main: 'main.js',
      ...manifest
    }
  }
  const ensureWorker = vi.fn(() => (ensure ? ensure(worker) : Promise.resolve(worker)))
  const service = {
    findApprovedPlugin: vi.fn((key: string) => (key === PLUGIN_KEY ? plugin : null)),
    eventDelivery: { ensureWorker }
  }
  setPluginServiceForRpc(asPluginService(service))
  return { ensureWorker, worker }
}

type FixtureContextRaw = {
  botIdForSession: (sessionId: string) => string | undefined
  plan: (...args: unknown[]) => Promise<unknown>
  turnEnded: (...args: unknown[]) => void
  turnReplied: (...args: unknown[]) => void
  handedOver: (...args: unknown[]) => void
  dispose: () => void
}

type FixturePlanResult = {
  text: string
  given: () => { instructionsRecorded: boolean }
}

export function createContext(): {
  context: BotTurnContext
  raw: FixtureContextRaw
  planResult: FixturePlanResult
} {
  const planResult: FixturePlanResult = {
    text: 'host plan',
    given: () => ({ instructionsRecorded: true })
  }
  const plan = vi.fn(async () => planResult)
  const raw = {
    botIdForSession: vi.fn((_sessionId: string): string | undefined => 'bot-1'),
    plan,
    turnEnded: vi.fn(),
    turnReplied: vi.fn(),
    handedOver: vi.fn(),
    dispose: vi.fn()
  }
  return { context: asBotTurnContext(raw), raw, planResult }
}

export const botState: {
  id: string
  name: string
  chatSessionId: string
  memoryPlugin: string | undefined
  members: never[]
  shares: never[]
} = {
  id: 'bot-1',
  name: 'Scout',
  chatSessionId: 's1',
  memoryPlugin: PLUGIN_KEY,
  members: [],
  shares: []
}
const bot = asBot(botState)
export const botById = (id: string) => (id === 'bot-1' ? bot : undefined)

export function resetPluginMemoryFixture(): void {
  setPluginServiceForRpc(null)
  botState.memoryPlugin = PLUGIN_KEY
  vi.restoreAllMocks()
}
