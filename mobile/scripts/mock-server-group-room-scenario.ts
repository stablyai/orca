import type { BotGroupTranscript } from '../../src/shared/bots/groups/bot-group-transcript'
import type { AgentSessionSubscribeEvent } from '../../src/shared/agent-session/agent-session-wire'
import { AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY } from '../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  BOTS_GROUPS_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY
} from '../../src/shared/bot-runtime-capabilities'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../src/shared/remote-runtime/protocol/protocol-version'
import type { RpcRequest, RpcResponse } from './mock-server-rpc-handlers'

const SESSION_ID = 'chat-atlas'
const CREATED_AT = Date.now()

const BOT = {
  id: 'bot-atlas',
  // Longer than a phone's line, so the page check sees the name give way to its status.
  name: 'Example release, changelog and package publishing helper',
  folder: 'atlas',
  folderWorkspaceId: 'atlas',
  avatar: null,
  paused: false,
  agent: 'claude',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null
}

const ROOM: BotGroupTranscript = {
  group: {
    id: 'release-room',
    name: 'Release group',
    hostId: 'local',
    revision: 1,
    folder: 'release-group',
    folderWorkspaceId: 'release-group',
    createdAt: CREATED_AT,
    members: [{ botId: BOT.id, sessionId: SESSION_ID }],
    replyMode: { kind: 'all' }
  },
  messages: ['Plan the release, please.', 'Keep it short.', 'Tell me before you tag it.'].map(
    (text, index) => ({
      id: `post-${index}`,
      groupId: 'release-room',
      sequence: index + 1,
      author: { kind: 'owner' },
      text,
      createdAt: CREATED_AT,
      turns: []
    })
  ),
  hasEarlier: false
}

const START = { epoch: 'mock-epoch', sequence: 0 }

/** The member's chat with nothing waiting; the page check pushes each prompt it draws. */
const EMPTY_CHAT: AgentSessionSubscribeEvent = {
  type: 'snapshot',
  sessionId: SESSION_ID,
  fence: 1,
  page: {
    sessionId: SESSION_ID,
    epoch: START.epoch,
    fence: 1,
    direction: 'tail',
    items: [],
    removedItemIds: [],
    submissions: [],
    window: { oldest: null, newest: null, nextCursor: START },
    hasOlder: false,
    hasNewer: false
  }
}

/** One group room with one bot, whose chat holds whatever prompt the page check pushes. */
export function handleMockGroupRoomRequest(
  request: RpcRequest,
  respond: (response: RpcResponse) => void,
  success: (id: string, result: unknown, streaming?: boolean) => RpcResponse,
  enabled?: boolean
): boolean {
  if (!enabled) {
    return false
  }
  const answered = {
    ok: true,
    replayed: false,
    fence: 1,
    cursor: START,
    value: {
      itemId: request.params?.itemId,
      revision: 2,
      resolution: { state: 'resolved', selectedOptionId: null, resolvedBy: null }
    }
  }
  const results: Record<string, unknown> = {
    'status.get': {
      runtimeId: 'mock-runtime',
      protocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleMobileVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
      capabilities: [
        BOTS_MOBILE_RUNTIME_CAPABILITY,
        BOTS_GROUPS_RUNTIME_CAPABILITY,
        AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY
      ],
      graphStatus: 'ready',
      windowCount: 1,
      tabCount: 1,
      terminalCount: 0
    },
    'bots.list': { bots: [BOT], botsEnabled: true, hideBotCreatedWorkspaces: false },
    'bots.groups.read': ROOM,
    'agentSession.hold': { ok: true },
    'agentSession.release': { ok: true },
    'agentSession.subscribe': EMPTY_CHAT,
    'agentSession.respondToApproval': answered,
    'agentSession.respondToQuestion': answered
  }
  if (!Object.hasOwn(results, request.method)) {
    return false
  }
  respond(success(request.id, results[request.method], request.method === 'agentSession.subscribe'))
  return true
}
