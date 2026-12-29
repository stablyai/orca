import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  AGENT_READ_DEFAULT_LIMIT,
  type AgentReadEntry,
  type AgentReadResult,
  type AgentReadTool
} from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { NativeChatMessage } from '../../../shared/native-chat/native-chat-types'
import type { AgentStatusState } from '../../../shared/agent-status/contracts/agent-status-types'
import { isCodexScriptItemId } from '#shared/native-chat/tools/native-chat-codex-script-rows'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { isPlainRecord } from '#shared/validation/plain-record'
import { redactCodexCommand } from '../../codex/history/rollouts/codex-command-presentation'
import { MAX_WORKER_TRANSCRIPT_BLOCK_CHARS } from '../orchestration/workers/transcripts/worker-transcript-payload'
import type { NativeChatTurnEvidence } from '../../native-chat/transcript-decoding/transcript-turn-evidence'
import type { RpcContext } from '../rpc/core'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  canReadWorkerTranscript,
  readWorkerTranscript
} from '../orchestration/workers/transcripts/worker-transcript-read'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import type { TerminalAgentTranscriptSource } from '../../agent-hooks/server/rows/terminal-agent-directory'
import { sameProviderKey } from '../../agent-hooks/identity/agent-provider-key'
import { tuiAgentDisplayName } from '../../../shared/agent-launch/catalog/tui-agent-display-names'
import { needsWslHostTranslation } from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import {
  isReverseLookupUnavailable,
  type ReverseLookupUnavailable
} from '../../agent-hooks/identity/agent-identity-worker-protocol'
import type { ResolvedAgentConversation } from './agent-conversation-address'
import { AgentConversationRefusal } from './agent-conversation-refusal'

type ReadRequest = { limit?: number }

/** One page of what an agent said, by its conversation, never by a pane: a chat's own history,
 *  or a terminal agent's transcript. Reading needs no running agent and never starts one.
 *
 *  Trust boundary: a terminal agent's transcript is the file its own hooks reported for that
 *  conversation. It is read only through that provider's transcript decoder, which yields the
 *  provider's messages and nothing else; there is no raw-file fallback. Callers need the same
 *  workspace permission `orchestration worker-read` uses for the same reader. */
export async function readAgentConversation(
  ctx: RpcContext,
  resolved: ResolvedAgentConversation,
  request: ReadRequest
): Promise<AgentReadResult> {
  const limit = request.limit ?? AGENT_READ_DEFAULT_LIMIT
  return resolved.kind === 'chat'
    ? readChat(ctx, resolved, limit)
    : readTerminalTranscript(ctx, resolved.orcaSessionId, limit)
}

async function readChat(
  ctx: RpcContext,
  resolved: Extract<ResolvedAgentConversation, { kind: 'chat' }>,
  limit: number
): Promise<AgentReadResult> {
  const { record, store, orcaSessionId } = resolved
  requireStructuredAgentAudience(ctx, record.provider)
  // The session that continues the conversation now: a /clear root reads its current chat.
  const running = resolveLineageRunningSession(store, record.sessionId)
  if (running.kind === 'other-host') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Agent ${orcaSessionId} runs on another host. Read it there, or add \`--environment <host>\`.`
    )
  }
  if (running.kind === 'unverifiable') {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Orca can't verify agent ${orcaSessionId}'s current conversation after /clear. Open the agent in Orca and try reading it again.`
    )
  }
  const sessionId = running.sessionId
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const page = await host.reads.agentReadPage(sessionId, limit)
  return {
    orcaSessionId,
    kind: 'chat',
    agent: record.provider,
    source: 'chat',
    entries: page.entries,
    limited: page.limited,
    ...(page.state ? { state: page.state } : {})
  }
}

async function readTerminalTranscript(
  ctx: RpcContext,
  orcaSessionId: string,
  limit: number
): Promise<AgentReadResult> {
  const locate = (
    known?: TerminalAgentTranscriptSource
  ): Promise<TerminalAgentTranscriptSource | ReverseLookupUnavailable | null | undefined> =>
    agentHookServer.terminalAgentTranscriptSource(
      orcaSessionId,
      () => ctx.runtime.parts.sessions.readLocalSleepingAgentSessions(),
      known
    )
  const source = await locate()
  if (source === undefined) {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Orca can't look up where agent ${orcaSessionId}'s transcript is right now. Try again in a moment.`
    )
  }
  if (isReverseLookupUnavailable(source)) {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Orca can't look up agent ${orcaSessionId}'s saved transcript with this identity file in the current version. Open it with the newer Orca version that wrote the file, or read an agent that's open now from \`orca agent list\`.`
    )
  }
  if (source === null || !canReadWorkerTranscript(source.key.agent)) {
    throw new AgentConversationRefusal(
      CODES.noTranscript,
      source === null
        ? `Orca has no transcript location for agent ${orcaSessionId} right now.`
        : `Orca can't read ${source.key.agent} transcripts, so agent ${orcaSessionId} has nothing to read here.`
    )
  }
  const { key, providerSession } = source
  if (
    !key.wslDistro &&
    providerSession.transcriptPath &&
    needsWslHostTranslation(providerSession.transcriptPath)
  ) {
    // A saved guest path with no distro names no file this host can open.
    throw new AgentConversationRefusal(
      CODES.noTranscript,
      `Orca can't read ${tuiAgentDisplayName(key.agent) ?? key.agent} agent ${orcaSessionId}'s transcript because its saved location doesn't identify which WSL distro holds it. Run \`orca agent show ${orcaSessionId}\` to find any open terminal for this agent and view it there.`
    )
  }
  const transcript = await readWorkerTranscript({
    agent: key.agent,
    sessionId: providerSession.id,
    transcriptPath: providerSession.transcriptPath,
    // The key's own distro keeps a WSL agent's guest path on that guest.
    ...(key.wslDistro ? { wslDistro: key.wslDistro } : {}),
    limit
  })
  if (!transcript.ok) {
    throw new AgentConversationRefusal(
      CODES.noTranscript,
      `Orca couldn't read agent ${orcaSessionId}'s transcript (${transcript.reason.replaceAll('_', ' ')}).`
    )
  }
  // What vouched for the file may have ended, or the conversation moved to another file, meanwhile.
  const after = await locate(source)
  if (
    isReverseLookupUnavailable(after) ||
    !after ||
    !sameProviderKey(after.key, key) ||
    after.providerSession.id !== providerSession.id ||
    after.providerSession.transcriptPath !== providerSession.transcriptPath
  ) {
    throw new AgentConversationRefusal(
      CODES.unavailable,
      `Agent ${orcaSessionId}'s transcript changed while Orca was reading it. Read it again.`
    )
  }
  const entries = transcriptEntries(transcript.messages, key.agent === 'codex')
  const state = transcriptTurnState(transcript.turn, transcript.messages)
  return {
    orcaSessionId,
    kind: 'terminal',
    agent: key.agent,
    source: 'transcript',
    entries,
    limited: transcript.limited || entries.some((entry) => entry.shortened),
    ...(state ? { state } : {})
  }
}

/** The newest turn marker in the bytes read: a prompt with no end after it is `working`; `done`
 *  needs an explicit end whose reply is the newest entry here. Anything else is unknown. */
function transcriptTurnState(
  turn: NativeChatTurnEvidence | undefined,
  messages: readonly NativeChatMessage[]
): AgentStatusState | undefined {
  if (turn?.state === 'working') {
    return 'working'
  }
  // A background command that ends after the reply does not reopen the turn.
  const newest = messages.findLastIndex(
    (message) =>
      transcriptEntries([message]).length > 0 &&
      !(isCodexScriptItemId(message.id) && message.blocks.some(({ type }) => type === 'tool-call'))
  )
  const [reply] = transcriptEntries(messages.slice(newest, newest + 1))
  return turn?.state === 'completed' &&
    turn.replyIndex === newest &&
    reply?.kind === 'message' &&
    reply.role === 'assistant' &&
    reply.text.trim().length > 0
    ? 'done'
    : undefined
}

/** One entry per transcript message, its tool calls folded in, so `limit` messages are at most
 *  `limit` entries. */
function transcriptEntries(
  messages: readonly NativeChatMessage[],
  codex = false
): AgentReadEntry[] {
  const entries: AgentReadEntry[] = []
  for (const message of messages) {
    if (message.role === 'reasoning' || message.role === 'tool') {
      continue
    }
    const text = message.blocks
      .map((block) => (block.type === 'text' ? block.text : ''))
      .filter((part) => part.length > 0)
      .join('\n')
      .trim()
    const tools = message.blocks.flatMap((block) =>
      block.type === 'tool-call'
        ? [{ name: block.name, ...(block.state ? { state: block.state } : {}) }]
        : []
    )
    if (text.length > 0 || tools.length > 0) {
      const entry: AgentReadEntry = {
        kind: 'message',
        role: message.role,
        text,
        ...(tools.length > 0 ? { tools } : {})
      }
      if (codex && tools[0] && message.role === 'assistant' && isCodexScriptItemId(message.id)) {
        addCodexToolDetails(message, tools[0], entry)
      }
      entries.push(entry)
    }
  }
  return entries
}

function addCodexToolDetails(
  message: NativeChatMessage,
  tool: AgentReadTool,
  entry: AgentReadEntry
): void {
  const [call, result] = message.blocks
  if (
    call?.type !== 'tool-call' ||
    call.callId !== message.id ||
    call.mcpIdentity ||
    !isPlainRecord(call.input)
  ) {
    return
  }
  function detail(value: string): string {
    const marker = value.match(/\n?\u2026 \(truncated\)$/)?.[0] ?? ''
    const prefix = value.slice(0, value.length - marker.length)
    // Clipping can leave a credential fragment too short for the redactor to recognize.
    const complete = marker ? prefix.replace(/(?:^|[ \t\r\n])[^ \t\r\n]*$/, '') : prefix
    const body = redactCodexCommand(complete)
    if (body.length + marker.length <= MAX_WORKER_TRANSCRIPT_BLOCK_CHARS) {
      return body + marker
    }
    entry.shortened = true
    const suffix = marker || '… (truncated)'
    return sliceAtCodeUnitLimit(body, MAX_WORKER_TRANSCRIPT_BLOCK_CHARS - suffix.length) + suffix
  }
  const { command, path } = call.input
  const paired = result?.type === 'tool-result' && result.callId === call.callId
  // Generic assistant blocks can imitate a Diff pair but carry no explicit success.
  if (call.name === 'Diff' && !call.state && paired && result.isError === false && result.output) {
    if (typeof path === 'string') {
      tool.path = detail(path)
    }
  } else if (
    (call.exitCode !== undefined || call.durationMs !== undefined) &&
    (call.state === 'completed' || call.state === 'failed') &&
    typeof command === 'string' &&
    ['shell', 'read', 'search', 'list'].includes(call.name)
  ) {
    tool.command = detail(command)
    if (call.exitCode !== undefined) {
      tool.exitCode = call.exitCode
      if (paired) {
        tool.result = detail(result.output)
      }
    }
  }
}
