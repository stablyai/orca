import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isStructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { portableChat } from '../../bots/migration/migration-bundle'
import {
  saveTransfer,
  serializedMigration,
  type Transfer
} from '../../bots/migration/migration-state'
import { importMessages } from '../../bots/migration/chat-import'
import { requireStructuredHost } from '../../bots/hosts/bot-structured-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { createStructuredAgentSessionForWorktreeLazily } from '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create-lazy'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { forgetUnstartedImport } from '../chat-deletion/orca-chat-delete'
import { requireDestination } from './catalog'

const workspaceBundle = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      scope: z.literal('workspace'),
      transferId: z.uuid(),
      source: z.uuid(),
      target: z.uuid(),
      from: z.string().regex(/^[a-f0-9]{32}$/),
      to: z.string().regex(/^[a-f0-9]{32}$/),
      kind: z.enum(['worktree', 'folder']),
      agent: z.string().max(100).refine(isStructuredAgentId),
      archived: z.boolean(),
      chat: portableChat
    })
    .strict()
)
export type WorkspaceBundle = z.infer<typeof workspaceBundle>

export function decodeMove(raw: string, source: string, target: string) {
  if (Buffer.byteLength(raw) > 8388608) {
    throw new Error('Chat exceeds the 8 MiB migration limit.')
  }
  const parsed = workspaceBundle.safeParse(JSON.parse(raw))
  if (
    !parsed.success ||
    parsed.data.source !== source ||
    parsed.data.target !== target ||
    source === target
  ) {
    throw new Error('Invalid workspace transfer.')
  }
  return parsed.data
}

export function receiveWorkspaceChat(
  runtime: OrcaRuntimeService,
  peer: string,
  source: string,
  target: string,
  raw: string
) {
  const bundle = decodeMove(raw, source, target)
  const { transferId: id, chat } = bundle
  const digest = createHash('sha256').update(raw).digest('hex')
  return serializedMigration(async (state) => {
    const previous = state[id]
    if (previous) {
      if (
        previous.side !== 'in' ||
        previous.peer !== peer ||
        previous.digest !== digest ||
        previous.workspaceKey !== bundle.to
      ) {
        throw new Error('Workspace move identity changed.')
      }
      if (previous.status === 'complete') {
        return previous.workspaceReceipt ?? null
      }
      if (previous.status === 'aborted') {
        return null
      }
    }
    const host = await requireStructuredHost(runtime)
    const targetEntry = await requireDestination(runtime, target, bundle.to).catch(() => null)
    const sessionId = randomUUID()
    const transfer: Transfer = {
      id,
      subject: source,
      side: 'in',
      peer,
      workspaceKey: bundle.to,
      botId: '',
      whole: false,
      chats: [sessionId],
      paused: false,
      status: 'preparing',
      digest
    }
    if (previous) {
      if (!targetEntry) {
        throw new Error('Restore the original target workspace before retrying.')
      }
      await forgetUnstartedImport(host, previous.chats[0], targetEntry.id)
    }
    if (!targetEntry || targetEntry.workspace.kind !== bundle.kind) {
      await saveTransfer({ ...transfer, status: 'aborted' })
      return null
    }
    await saveTransfer(transfer)
    try {
      const result = await createStructuredAgentSessionForWorktreeLazily({
        runtime,
        ensureHost: async () => host,
        caller: { callerKey: `workspace-migration:${id}` },
        envelope: {
          sessionId,
          clientOperationId: mintAgentSessionOperationId(Date.now()),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        agent: bundle.agent,
        worktree: `id:${targetEntry.id}`,
        person: bundle.archived ? 'no-one' : 'owner',
        stampsActsFor: true,
        activate: false,
        atRest: true,
        userConversationName: chat.title || undefined
      })
      const created = host.deps.store.getConversation(sessionId)
      if (
        !result.ok ||
        !created?.neverStarted ||
        created.location.workspaceId !== targetEntry.id ||
        created.location.executionHostId !== 'local'
      ) {
        throw new Error('Destination did not create the requested chat.')
      }
      if (bundle.archived) {
        await host.tabs.setSessionTabVisibility(sessionId, false)
      }
      await importMessages(host, sessionId, bundle, chat)
      const workspaceReceipt = { sessionId, workspace: bundle.to }
      const history = chat.messages
        .map((m) => `${m.role}: ${m.blocks.join('\n')}`)
        .join('\n')
        .slice(-24000)
      await saveTransfer({
        ...transfer,
        status: 'complete',
        workspaceReceipt,
        context: { [sessionId]: [chat.summary.slice(0, 2000), history].join('\n') }
      })
      return workspaceReceipt
    } catch {
      await forgetUnstartedImport(host, sessionId, targetEntry.id)
      await saveTransfer({ ...transfer, status: 'aborted' })
      return null
    }
  })
}
