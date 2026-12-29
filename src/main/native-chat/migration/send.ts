import { randomUUID } from 'node:crypto'
import {
  ChatMoveReceipt,
  type ChatMoveRequest,
  type MoveResult,
  type MovePlan
} from '#shared/rpc-contract/workspace-chat-migration'
import { requireStructuredHost } from '../../bots/hosts/bot-structured-host'
import { exportChat } from '../../bots/migration/chat-export'
import {
  serializedMigration,
  saveTransfer,
  writingChat,
  type Transfer
} from '../../bots/migration/migration-state'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { sourceCatalog } from './catalog'
import { planMoves } from './selection'
import { decodeMove, type WorkspaceBundle } from './transfer'

export async function workspacePlan(
  runtime: OrcaRuntimeService,
  source: string,
  to: string,
  workspaceId?: string
) {
  const hosts = runtime.parts.orchestration
  const server = await hosts.resolveOrchestrationWorkerServer(to)
  if (server.sharedHost) {
    throw new Error('Choose an owner-paired server.')
  }
  const options = { expectedEnvironmentPairingRevision: server.pairingRevision }
  const remote = await hosts.callOrchestrationWorkerServer(
    server.environmentId,
    'chats.migration.destinations',
    { source },
    30000,
    undefined,
    options
  )
  if (remote.installation === source) {
    throw new Error('Choose another installation.')
  }
  const plan: MovePlan = {
    ...(await sourceCatalog(runtime, source, workspaceId)),
    destinations: remote.workspaces
  }
  return { plan, server, options, target: remote.installation }
}

export async function moveWorkspaceChats(
  runtime: OrcaRuntimeService,
  source: string,
  request: ChatMoveRequest
) {
  const { plan, server, options, target } = await workspacePlan(runtime, source, request.to)
  const jobs = planMoves(plan, request.selection)
  if (request.expectedIds) {
    const expected = new Set(request.expectedIds)
    if (jobs.length !== expected.size || jobs.some((job) => !expected.has(job.row.id))) {
      throw new Error('Chat selection changed. Review the move again.')
    }
  }
  const host = await requireStructuredHost(runtime)
  const peer = JSON.stringify([server.peerFingerprint, target])
  const results: MoveResult[] = []
  for (const job of jobs) {
    const { row } = job
    const item: MoveResult = { id: row.id, workspace: row.workspace }
    results.push(item)
    try {
      item.receipt = await serializedMigration(async (state) => {
        const subject = JSON.stringify([row.id, row.workspace, job.target.key])
        const previous = Object.values(state).find(
          (t) => t.side === 'out' && t.status !== 'aborted' && t.chats.includes(row.id)
        )
        if (previous && (previous.subject !== subject || previous.peer !== peer)) {
          throw new Error('A different destination already owns this move.')
        }
        if (previous?.workspaceReceipt) {
          return previous.workspaceReceipt
        }
        let transfer: Transfer = previous ?? {
          id: randomUUID(),
          side: 'out',
          peer,
          subject,
          workspaceKey: row.workspace,
          botId: '',
          whole: false,
          paused: false,
          status: 'preparing',
          chats: [row.id]
        }
        if (!transfer.raw) {
          await saveTransfer(transfer)
          try {
            const record = host.deps.store.getConversation(row.id)
            if (
              !record ||
              record.ownerObservation.claimStatus !== 'released' ||
              record.ownerObservation.handoffStage ||
              writingChat(row.id)
            ) {
              throw new Error('Wait for the chat to become idle before moving it.')
            }
            const chat = await exportChat(host, {
              id: row.id,
              title: row.title,
              lastAsked: record.lastTurn?.prompt ?? null,
              lastSaid: record.lastTurn?.reply ?? null
            })
            const bundle: WorkspaceBundle = {
              version: 1,
              scope: 'workspace',
              transferId: transfer.id,
              source,
              target,
              from: row.workspace,
              to: job.target.key,
              kind: job.source.kind,
              agent: row.agent,
              archived: row.archived,
              chat
            }
            const raw = JSON.stringify(bundle)
            decodeMove(raw, source, target)
            transfer = { ...transfer, status: 'sending', raw }
            await saveTransfer(transfer)
          } catch (error) {
            await saveTransfer({ ...transfer, status: 'aborted', raw: undefined })
            throw error
          }
        }
        const reply = await runtime.parts.orchestration
          .callOrchestrationWorkerServer(
            server.environmentId,
            'chats.migration.accept',
            { source, raw: transfer.raw! },
            120000,
            undefined,
            options
          )
          .catch(() => {
            throw new Error(
              'Unconfirmed. Retry with the same mapping. The original stays read-only.'
            )
          })
        if (reply === null) {
          await saveTransfer({ ...transfer, status: 'aborted', raw: undefined })
          throw new Error('The destination declined this chat. The original is unchanged.')
        }
        const receipt = ChatMoveReceipt.parse(reply)
        if (receipt.workspace !== job.target.key) {
          throw new Error('Destination mismatch. Retry with the original mapping.')
        }
        await saveTransfer({
          ...transfer,
          status: 'complete',
          raw: undefined,
          workspaceReceipt: receipt
        })
        return receipt
      })
      if (request.archiveLocal && !row.archived) {
        await closeStructuredAgentSessionChild(row.id, { runtime, evictedBy: 'tab-close' })
      }
    } catch (error) {
      item.error = error instanceof Error ? error.message : 'Move failed.'
    }
  }
  return results
}
