import { createHash, timingSafeEqual } from 'node:crypto'
import { AGENT_CONVERSATION_REFUSAL_CODES as CODES } from '#shared/agent-conversations/agent-conversation-contracts'
import {
  OWNER_CONTROL_KEY_PATTERN,
  type PendingPermission,
  type PermissionAnswerResult,
  type PermissionListResult
} from '#shared/agent-conversations/agent-owner-control-contracts'
import { structuredAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { RpcContext } from '../rpc/core'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from '../rpc/methods/structured-sessions/creation/structured-agent-session-gate'
import { resolveLineageRunningSession } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { mintAgentSessionOperationId } from '../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import {
  chatApprovalRedactedAcrossLines,
  workerApprovalOption
} from '../orchestration/workers/approvals/worker-approval'
import { resolveAgentConversation } from './agent-conversation-address'
import { projectAgentConversationList } from './agent-conversation-list'
import { fromOwnersTerminal } from '../rpc/methods/bots/access/owner-turn'
import { AgentConversationRefusal } from './agent-conversation-refusal'

/** Who the chat records as having answered. */
const CALLER = { callerKey: 'trusted-local:owner-control' } as const

// As `agent list` does: no workspace page may hide a waiting chat.
const WORKSPACE_LIMIT = 10_000

function refuse(message: string): never {
  throw new AgentConversationRefusal(CODES.ownerRefused, message)
}

/** This computer's socket only, never a paired device or a named agent, and only with the key
 *  made in Settings. No key made means off. A guard, not a lock: an agent can clear its environment. */
async function requireOwner(ctx: RpcContext, key: string): Promise<void> {
  if (
    ctx.caller?.kind !== 'local-cli' ||
    ctx.clientKind !== undefined ||
    ctx.plugin !== undefined ||
    ctx.orchestrationCompatibilityEvidence?.agentSessionId !== undefined ||
    !(await fromOwnersTerminal(ctx))
  ) {
    refuse('Owner control works only from a local program on this computer, not from an agent.')
  }
  const stored = ctx.runtime.parts.host.getClientSettings().ownerControlKeyHash
  if (!stored) {
    refuse('Owner control is off. Turn it on in Orca Settings on this computer.')
  }
  const given = createHash('sha256').update(key).digest()
  const expected = Buffer.from(stored, 'hex')
  if (
    !OWNER_CONTROL_KEY_PATTERN.test(key) ||
    expected.length !== given.length ||
    !timingSafeEqual(given, expected)
  ) {
    refuse('That owner control key is not the one in Orca Settings.')
  }
}

/** The chat an ID names now, on this computer. Callers check the key first. */
async function ownerChat(ctx: RpcContext, id: string) {
  const resolved = await resolveAgentConversation(ctx.runtime.parts.host, id)
  if (resolved.kind === 'terminal') {
    refuse('Owner control reaches chats only; use the terminal commands for a terminal agent.')
  }
  requireStructuredAgentAudience(ctx, resolved.record.provider)
  const running = resolveLineageRunningSession(resolved.store, resolved.record.sessionId)
  if (running.kind === 'unverifiable') {
    throw new AgentConversationRefusal(CODES.unavailable, running.reason)
  }
  if (running.kind !== 'here') {
    refuse("This chat's current conversation is not on this computer.")
  }
  const { sessionId } = running
  if (sessionId.startsWith('bot-group-')) {
    refuse('A bot group conversation is answered in Orca.')
  }
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  return { host, sessionId, orcaSessionId: resolved.orcaSessionId }
}

type OwnerChat = Awaited<ReturnType<typeof ownerChat>>

function envelope(chat: OwnerChat, method: string, fields: Record<string, unknown>) {
  const { sessionId } = chat
  const fence = chat.host.deps.store.getConversation(sessionId)?.currentFence
  if (fence === undefined) {
    refuse('Orca cannot act on this chat right now. Open it in Orca.')
  }
  return {
    sessionId,
    clientOperationId: mintAgentSessionOperationId(Date.now()),
    expectedRuntimeFence: fence,
    payloadFingerprint: structuredAgentSessionPayloadFingerprint({ method, sessionId, fields })
  }
}

/** The approvals the chat can still be answered on; questions stay in Orca. */
async function openApprovals(chat: OwnerChat) {
  const work = await chat.host.reads.currentWorkAtRest(chat.sessionId)
  return (work?.actionablePrompts() ?? []).flatMap(({ itemId, revision, body }) =>
    body.kind === 'approval' && body.resolution.state === 'pending'
      ? [{ itemId, revision, body }]
      : []
  )
}

/** Every open approval of the chats `agent list` shows. An ID hashes the chat, the request, its
 *  revision and what it says, so an old one can never name anything else. A chat that cannot
 *  be read is named, so it neither hides the others nor passes for having nothing open. */
async function openPermissions(ctx: RpcContext) {
  const { agents } = projectAgentConversationList(
    await ctx.runtime.parts.overview.getWorktreePs(WORKSPACE_LIMIT, true, false, undefined, {
      agentInventory: true
    })
  )
  const chats = new Map(
    agents.flatMap(({ kind, orcaSessionId, workspace }) =>
      kind === 'chat' && orcaSessionId ? [[orcaSessionId, workspace] as const] : []
    )
  )
  const open = []
  const unreadableChats: string[] = []
  for (const [id, workspace] of chats) {
    let chat: OwnerChat
    let approvals: Awaited<ReturnType<typeof openApprovals>>
    try {
      chat = await ownerChat(ctx, id)
      approvals = await openApprovals(chat)
    } catch (error) {
      // A chat owner control does not reach, such as a bot group, is left to Orca. A refusal
      // that only says the chat could not be read still names it.
      if (
        !(error instanceof AgentConversationRefusal) ||
        error.code === CODES.unknown ||
        error.code === CODES.unavailable
      ) {
        console.warn(`Owner control could not read chat ${id}:`, error)
        unreadableChats.push(id)
      }
      continue
    }
    for (const { itemId, revision, body } of approvals) {
      const { kind: _kind, options: _options, resolution: _resolution, ...request } = body
      const digest = createHash('sha256')
        .update(JSON.stringify([chat.sessionId, itemId, revision, request]))
        .digest('hex')
      const permission: PendingPermission = {
        id: `perm_${digest.slice(0, 32)}`,
        orcaSessionId: chat.orcaSessionId,
        workspace,
        toolName: request.toolName ?? null,
        toolInput: request.detail,
        request
      }
      open.push({ permission, chat, itemId, revision, body })
    }
  }
  return { open, unreadableChats }
}

export async function permissionList(
  ctx: RpcContext,
  request: { key: string }
): Promise<PermissionListResult> {
  await requireOwner(ctx, request.key)
  const { open, unreadableChats } = await openPermissions(ctx)
  return { permissions: open.map(({ permission }) => permission), unreadableChats }
}

let lastAnswer: Promise<unknown> = Promise.resolve()

/** The one request an ID names, allowed once or denied. One answer at a time, so a second
 *  command with the same ID lists after the first and finds nothing pending. */
export async function permissionAnswer(
  ctx: RpcContext,
  request: { id: string; key: string; decision: 'allow' | 'deny' }
): Promise<PermissionAnswerResult> {
  await requireOwner(ctx, request.key)
  const answered = lastAnswer.then(() => answerOpenPermission(ctx, request))
  lastAnswer = answered.catch(() => {})
  return answered
}

async function answerOpenPermission(
  ctx: RpcContext,
  { id, decision }: { id: string; decision: 'allow' | 'deny' }
): Promise<PermissionAnswerResult> {
  const { open, unreadableChats } = await openPermissions(ctx)
  const prompt = open.find(({ permission }) => permission.id === id)
  if (!prompt) {
    throw new AgentConversationRefusal(
      CODES.notOpen,
      unreadableChats.length
        ? 'No pending permission with that ID in the chats Orca could read. Some could not be read. Nothing was answered.'
        : 'No pending permission has that ID: it was answered, changed or is gone. Nothing was answered.'
    )
  }
  if (
    decision === 'allow' &&
    (prompt.body.personOnly || chatApprovalRedactedAcrossLines(prompt.body))
  ) {
    refuse('Only a person looking at Orca may allow this request. You can deny it.')
  }
  const option = workerApprovalOption(prompt.body.options, decision)
  if (!option) {
    refuse(`This request offers no way to ${decision} just itself. Answer it in Orca.`)
  }
  const fields = { itemId: prompt.itemId, expectedRevision: prompt.revision, optionId: option.id }
  const result = await prompt.chat.host.mutations.respondToPrompt(CALLER, {
    envelope: envelope(prompt.chat, 'agentSession.respondTo:approval', fields),
    kind: 'approval',
    ...fields
  })
  if (!result.ok) {
    throw new AgentConversationRefusal(CODES.notOpen, result.refusal.message)
  }
  // The host reports success when someone else already gave the same answer.
  if (result.value.resolution.resolvedBy !== CALLER.callerKey) {
    throw new AgentConversationRefusal(
      CODES.notOpen,
      'That request was already answered in Orca. Nothing was answered.'
    )
  }
  return { id, decision }
}
