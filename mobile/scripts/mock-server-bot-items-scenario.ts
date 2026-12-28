import type { BotItem } from '../../src/shared/bots/items/bot-items'
import {
  BOTS_ITEMS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../src/shared/bot-runtime-capabilities'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../src/shared/remote-runtime/protocol/protocol-version'
import type { RpcRequest, RpcResponse } from './mock-server-rpc-handlers'

// The bot's home shows the forked-chats scenario's tabs; the item's chat is another of them.
const BOT = {
  id: 'bot-scout',
  name: 'Scout',
  folder: 'scout',
  folderWorkspaceId: 'scout',
  avatar: null,
  paused: false,
  agent: 'claude',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: 'chat-fork'
}

const CREATED_AT = Date.now()

const ITEM: BotItem = {
  uid: 'item-labels',
  number: 7,
  owner: { botId: BOT.id, name: BOT.name },
  title: 'Fix the labels',
  description: null,
  doneMeans: null,
  status: 'working',
  chat: { id: 'chat-original', kind: 'chat', title: 'Label review' },
  madeBy: null,
  question: null,
  closeNote: null,
  wait: null,
  links: [],
  version: 1,
  lastEventId: 'e1',
  othersLastEventId: 'e1',
  snoozedUntil: null,
  lastActivityAt: CREATED_AT,
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
  closedAt: null
}

const MADE = {
  id: 'e1',
  kind: 'made',
  actor: { kind: 'bot', botId: BOT.id, chatId: ITEM.chat.id },
  data: {},
  at: CREATED_AT
}

/** One bot with one item, over the forked-chats scenario, which answers everything else. */
export function handleMockBotItemsRequest(
  request: RpcRequest,
  respond: (response: RpcResponse) => void,
  success: (id: string, result: unknown) => RpcResponse,
  enabled?: boolean
): boolean {
  if (!enabled) {
    return false
  }
  const results: Record<string, unknown> = {
    'status.get': {
      runtimeId: 'mock-runtime',
      protocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleMobileVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
      capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY, BOTS_ITEMS_RUNTIME_CAPABILITY],
      graphStatus: 'ready',
      windowCount: 1,
      tabCount: 4,
      terminalCount: 0
    },
    'bots.list': { bots: [BOT], botsEnabled: true, hideBotCreatedWorkspaces: false },
    'bots.items.owner.list': { items: [ITEM], counts: { working: 1 }, seenEventId: 'e1' },
    'bots.items.owner.show': { item: ITEM, events: [MADE] },
    'bots.items.owner.opened': { seenEventId: 'e1' }
  }
  if (!Object.hasOwn(results, request.method)) {
    return false
  }
  respond(success(request.id, results[request.method]))
  return true
}
