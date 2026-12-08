import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { actsForOwner } from '../../../../shared/bots/bot-acts-for'
import {
  WORKER_MAIL_RECEIPT_PRESENTATION,
  workerMailReceiptBody,
  type WorkerMailReceipt
} from '../../../../shared/native-chat/transcript/events/worker-mail-receipt'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { botOfHome } from '../../../bots/bot-home-membership'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { readBotConversationActsFor } from '../../../bots/bot-conversation-acts-for'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../orchestration/addressing/orchestration-caller-identity'
import { resolveOrchestrationParty } from '../../orchestration/addressing/orchestration-party'
import { canonicalOrcaSessionId } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  getRemoteDispatch,
  getRemoteOwnedQuestion
} from '../../orchestration/db/remote-owned/remote-dispatch-records'
import { readMessageSenderDispatch } from '../../orchestration/db/messages/message-sender-dispatch'
import {
  workerIdentity,
  workerIdentityName
} from '../../orchestration/workers/identity/worker-identity'
import { workerMailDestination } from './bot-worker-mail-destination'
import { readPeerWorkerMailEvidence } from './peer-worker-mail-evidence'

type RecordValue = Record<string, unknown>

function object(value: unknown): RecordValue | undefined {
  return isRecord(value) ? value : undefined
}

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function root(sessionId: string): string {
  return isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
}

function creatorOf(db: OrchestrationDb, dispatchId: string): string | null {
  const remote = getRemoteDispatch(db, dispatchId)
  if (remote) {
    return remote.asker_proven === 1 ? remote.creator_orca_session_id : null
  }
  const seen = new Set<string>()
  let id: string | null = dispatchId
  while (id && !seen.has(id) && seen.size < 16) {
    seen.add(id)
    const dispatch = db.getDispatchContextById(id)
    if (!dispatch) {
      return null
    }
    if (dispatch.creator_orca_session_id) {
      return dispatch.creator_orca_session_id
    }
    id = dispatch.creator_dispatch_id ?? dispatch.follow_up_of_dispatch_id
  }
  return null
}

function dispatchForAddress(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  address: string
): string | undefined {
  if (address.startsWith('dispatch:')) {
    return address.slice('dispatch:'.length)
  }
  const run = address.startsWith('run:') ? db.getRun(address.slice('run:'.length)) : undefined
  const target =
    run?.coordinator_handle ??
    (run?.coordinator_orca_session_id
      ? `orca_session_id:${run.coordinator_orca_session_id}`
      : address)
  const party = resolveOrchestrationParty(target, db)
  const handle = party.terminalHandle ?? party.address
  const paneKey = party.paneKey ?? runtime.getTerminalPaneKey(handle) ?? undefined
  const candidates = db.getActiveDispatchMailboxOwners(handle, paneKey)
  return candidates.length === 1 ? candidates[0]?.id : undefined
}

function acceptedRows(result: unknown): RecordValue[] {
  const value = object(result)
  if (!value || object(value.lifecycle)?.action === 'rejected') {
    return []
  }
  if (Array.isArray(value.messages)) {
    return value.messages.flatMap((row) => {
      const message = object(row)
      return message ? [message] : []
    })
  }
  const message = object(value.message)
  if (message && string(message.id)) {
    return [object(value.relay)?.accepted === true ? { ...message, relayed: true } : message]
  }
  const relay = object(value.relay)
  if (relay?.accepted === true && string(relay.messageId)) {
    return [{ id: relay.messageId, relayed: true }]
  }
  const dispatchId = string(value.dispatchId)
  if (value.state === 'ready' && dispatchId && string(value.delivery)) {
    return [{ id: `follow-up:${dispatchId}` }]
  }
  return []
}

/** Capture the exact sender chat before routing, then write only after the mail was accepted. */
export function prepareBotWorkerMailReceipt(
  runtime: OrcaRuntimeService,
  method: string,
  params: unknown,
  caller: OrchestrationEntryCaller | undefined
): ((result: unknown) => Promise<void>) | null {
  if (method !== 'orchestration.send' && method !== 'orchestration.reply') {
    return null
  }
  const session = sessionCallerOf(caller)
  const values = object(params)
  if (!session || !values || isBotGroupMemberSession(session.sessionId)) {
    return null
  }
  try {
    const bot = botOfHome(runtime.bots, session)
    const host = getStructuredAgentSessionHost()
    if (!bot || !host || !runtime.bots.enabled()) {
      return null
    }
    const db = runtime.getOrchestrationDb()
    const callerRoot = root(session.sessionId)
    const record = readBotConversationActsFor(runtime, callerRoot)
    const ownerChat =
      (bot.chatSessionId && root(bot.chatSessionId) === callerRoot) ||
      (record && actsForOwner(record.actsFor))
    const isOwnWorker = (dispatchId: string): boolean => {
      const creator = creatorOf(db, dispatchId)
      if (!creator) {
        return false
      }
      if (root(creator) === callerRoot) {
        return true
      }
      if (!ownerChat || botOfSession(runtime.bots, creator)?.id !== bot.id) {
        return false
      }
      const creatorRecord = readBotConversationActsFor(runtime, root(creator))
      return !creatorRecord || actsForOwner(creatorRecord.actsFor)
    }
    const explicit = string(values.to)
    const originalId = method === 'orchestration.reply' ? string(values.id) : undefined
    const peerMail = Boolean(
      (method === 'orchestration.send' &&
        explicit &&
        !explicit.startsWith('dispatch:') &&
        values.on &&
        !values.onClient) ||
      (originalId && db.getPeerMailMessage(originalId))
    )
    let target: string | undefined
    if (method === 'orchestration.reply') {
      if (originalId) {
        target =
          db.getQuestion(originalId)?.dispatch_id ??
          getRemoteOwnedQuestion(db, originalId)?.dispatch_id ??
          readMessageSenderDispatch(db, originalId)?.dispatchId
      }
    } else if (
      explicit &&
      !explicit.startsWith('@') &&
      !values.onClient &&
      (!values.on || explicit.startsWith('dispatch:'))
    ) {
      target = dispatchForAddress(runtime, db, explicit)
    }
    if (target && !isOwnWorker(target)) {
      target = undefined
    }
    if (!target && !peerMail && !(method === 'orchestration.send' && explicit?.startsWith('@'))) {
      return null
    }
    const destination = host.captureAgentStartDestination(session.sessionId)
    if (!destination) {
      return null
    }
    const captured = destination.catch(() => null)
    return async (result) => {
      try {
        const peerRecipient = peerMail ? readPeerWorkerMailEvidence(result) : undefined
        const rows = acceptedRows(result).flatMap((row) => {
          const address = string(row.to_handle)
          const resolved = address ? dispatchForAddress(runtime, db, address) : undefined
          const recipient = peerMail ? peerRecipient : (resolved ?? target)
          return recipient && isOwnWorker(recipient) ? [{ row, recipient }] : []
        })
        if (!rows.length) {
          return
        }
        const current = await captured
        if (!current) {
          return
        }
        const value = object(result)
        const replayed = object(value?.mutation)?.replayed === true || value?.duplicate === true
        const receiptId = string(rows[0]?.row.id)
        if (!receiptId) {
          return
        }
        const chat = workerMailDestination(db, callerRoot, receiptId, current, replayed)
        if (!chat) {
          return
        }
        for (const { row, recipient } of rows) {
          const id = string(row.id)
          if (!id) {
            continue
          }
          const identity = workerIdentity(db, recipient)
          const name = identity ? workerIdentityName(identity) : null
          const rawBody = typeof row.body === 'string' ? row.body : (string(values.body) ?? '')
          const body = sliceAtCodeUnitLimit(rawBody, 16000)
          const card: WorkerMailReceipt = {
            recipient: sliceAtCodeUnitLimit(name || `dispatch:${recipient}`, 200),
            type: sliceAtCodeUnitLimit(
              method === 'orchestration.reply'
                ? 'reply'
                : (string(row.type) ?? string(values.type) ?? 'status'),
              80
            ),
            subject: sliceAtCodeUnitLimit(string(row.subject) ?? string(values.subject) ?? '', 300),
            body,
            ...(body.length < rawBody.length ? { truncated: true } : {}),
            ...(row.relayed === true || db.getFederatedDispatch(recipient) ? { relayed: true } : {})
          }
          await host.appendAgentStart(
            chat,
            {
              messageId: `${WORKER_MAIL_RECEIPT_PRESENTATION}:${id}`,
              body: workerMailReceiptBody(card)
            },
            Date.now()
          )
        }
      } catch (error) {
        console.warn('[orchestration] recording worker mail in its sender chat failed', error)
      }
    }
  } catch (error) {
    console.warn('[orchestration] preparing worker mail in its sender chat failed', error)
    return null
  }
}
