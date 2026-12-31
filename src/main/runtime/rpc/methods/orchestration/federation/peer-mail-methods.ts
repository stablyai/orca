import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import { peerImageRefusal } from '../../../../orchestration/federation/peer-mail/peer-mail-delivery'
import { botItemMailImageBlocks } from '../../../../orchestration/mailbox/structured-mail/bot-item-mail-images'
import { rpcCallerOperationKey } from '../../../callers/rpc-caller-identity'
import type { RpcContext } from '../../../core'
import { MEMBER_OWN } from '../../../callers/rpc-method-callers'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isGeneratedId } from '../../../../orchestration/db/generated-id'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { FederationRelayItemRow } from '../../../../orchestration/db/orchestration-records'
import { withDeliveryHoldWarning } from '../messaging/send-delivery-hold'
import { deliverPeerMailToBot } from './peer-mail-bot-delivery'
import { workspaceTeammateOf } from '../../../../../bots/team-share/agent-workspace-tracker'
import { storePeerMailForAgent } from './peer-mail-agent-store'
import {
  peerMailSenderSnapshot,
  stripPeerMailSenderBotIdentity
} from '../../../../orchestration/federation/peer-mail/peer-mail-sender-snapshot'
import { getPublishedHostDescriptor } from '../../../../hosts/platform-probe/host-descriptor'
import {
  peerWorkerReports,
  settleReadPeerWorkerReports
} from '../../../../orchestration/db/peer-runs/peer-worker-reports'
import { forgetReplacedClientPairing } from '../../../../orchestration/db/federation/replaced-client-pairings-store'
import { waitForPeerMail } from '../../../../orchestration/federation/peer-mail/peer-mail-waiters'
import {
  PeerMailAckParams,
  PeerMailDeliverParams,
  PeerMailPullParams
} from '#shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import {
  clientEnvironmentId,
  isClientEnvironment
} from '../../../../orchestration/federation/client-asks/client-ask-environment'
import {
  clientAskPullEnded,
  clientAskPullStarted
} from '../../../../orchestration/federation/client-asks/client-ask-listeners'
import { settleReplacedClientPairing } from '../../../../orchestration/federation/client-asks/client-ask-queue'

const NOTHING_DELIVERED = { effectsApplied: false } as const
const MAX_PULL_WAIT_MS = 25_000
const PULL_PAGE_SIZE = 50

/** Mail between servers comes only from a paired computer's Orca or a teammate's (over a share's
 *  device, admitted by `teammateMethodClass`), never a phone or this Orca's own clients. */
export function requireRuntimePairing(
  ctx: Pick<RpcContext, 'clientKind' | 'pairedDeviceId' | 'authenticatedCallerFingerprint'>
): string {
  if (
    ctx.clientKind !== 'runtime' ||
    ctx.pairedDeviceId === undefined ||
    !ctx.authenticatedCallerFingerprint
  ) {
    throw new OrchestrationError(
      'mail_requires_server_pairing',
      'Agent mail between Orca servers comes only from a paired computer. Nothing was delivered.',
      NOTHING_DELIVERED
    )
  }
  return ctx.authenticatedCallerFingerprint
}

// Where each pairing's next page starts, per database, when more conversations are pending than a page holds.
const pullRotations = new WeakMap<object, Map<string, number>>()

/** Every conversation with pending items gets an equal share of the page, so an item the paired Orca
 *  cannot import yet, which stays at its conversation's head, never starves another conversation. */
function pendingReplies(
  db: OrchestrationDb,
  peerFingerprint: string,
  holdBack: ReadonlySet<string>,
  clientEnvironment: string | null
): FederationRelayItemRow[] {
  const pending = db.peerMail
    .listPeerConversationIdsWithPendingReplies(peerFingerprint, clientEnvironment)
    .filter((id) => !holdBack.has(id))
  const share = Math.max(1, Math.floor(PULL_PAGE_SIZE / pending.length))
  const pullRotation = pullRotations.get(db.db) ?? new Map<string, number>()
  pullRotations.set(db.db, pullRotation)
  const start = pending.length > PULL_PAGE_SIZE ? (pullRotation.get(peerFingerprint) ?? 0) : 0
  pullRotation.set(peerFingerprint, (start + PULL_PAGE_SIZE) % Math.max(1, pending.length))
  return [...pending.slice(start), ...pending.slice(0, start)]
    .slice(0, PULL_PAGE_SIZE)
    .flatMap((id) => db.relayAcks.listPendingFederationRelay(id, relayDirectionOf(db, id), share))
    .slice(0, PULL_PAGE_SIZE)
}

/** A conversation this Orca opened with a paired computer carries asks to it; any other, replies home. */
function relayDirectionOf({ peerMail }: OrchestrationDb, id: string): 'to_home' | 'to_worker' {
  return peerMail.getPeerMailConversation(id)?.role === 'home' ? 'to_worker' : 'to_home'
}

export const ORCHESTRATION_PEER_MAIL_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.peerMailDeliver',
    access: {
      kind: 'localOnly',
      targets: {
        conversationId: 'conversation',
        messageId: 'message',
        to: 'party',
        threadId: 'message'
      }
    },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: MEMBER_OWN },
    params: PeerMailDeliverParams,
    handler: async (params, ctx) => {
      const peerFingerprint = requireRuntimePairing(ctx)
      const { runtime } = ctx
      const db = runtime.parts.orchestration.getOrchestrationDb()
      if (!isGeneratedId(params.messageId, 'msg')) {
        throw new OrchestrationError('invalid_argument', 'Mail between servers needs a message ID.')
      }
      // Replies wait in the relay keyed by conversation; any other id could name another Orca's dispatch there.
      if (!isGeneratedId(params.conversationId, 'peerconv')) {
        throw new OrchestrationError(
          'invalid_argument',
          'Mail between servers needs a conversation ID.',
          NOTHING_DELIVERED
        )
      }
      if (/^(run|dispatch|task):/.test(params.to) || params.to.startsWith('@')) {
        throw new OrchestrationError(
          'invalid_argument',
          `--on sends to one agent or bot on this server; ${params.to} is a mailbox. Nothing was delivered.`,
          NOTHING_DELIVERED
        )
      }
      // The sending Orca forgets a request it learns never arrived, so a refusal says so.
      const refused = (error: unknown): never => {
        throw error instanceof OrchestrationError &&
          error.data === undefined &&
          !db.inbox.getMessageById(params.messageId)
          ? new OrchestrationError(error.code, error.message, NOTHING_DELIVERED)
          : error
      }
      const teammate = workspaceTeammateOf(ctx)
      const images =
        params.item === undefined && params.attachments?.length ? params.attachments : undefined
      const uploadCaller =
        ctx.caller?.kind === 'paired-device' && !ctx.caller.agent && !teammate
          ? rpcCallerOperationKey(ctx.caller)
          : undefined
      if (
        images &&
        (!uploadCaller || !params.chat || params.type !== 'question' || params.homeOnceClosed)
      ) {
        throw peerImageRefusal('groupRemoteImagePairingRequired')
      }
      const botReceipt = () => {
        const message = { id: params.messageId, to: params.to }
        if (!images) {
          return { message }
        }
        // A replay or generic text receipt must never acknowledge different or missing images.
        const stored = db.inbox.getMessageById(params.messageId)
        const request = db.botRequests.getBotRequest(params.messageId)
        const blocks = stored ? botItemMailImageBlocks(stored) : []
        if (
          !stored ||
          stored.to_handle !== `orca_session_id:${params.chat}` ||
          request?.purpose !== 'question' ||
          params.to !== `bot:${request.to_bot_id}` ||
          blocks.length !== images.length ||
          blocks.some(({ path }, i) => path !== images[i])
        ) {
          // Mail may have landed. Do not mark a mismatched receipt as proof of refusal.
          const missing = new BotFailureError('groupRemoteImageReceiptMissing')
          throw new OrchestrationError('request_mismatch', missing.message, missing.data)
        }
        return { message, admittedImages: { chat: params.chat, count: blocks.length } }
      }
      // A retry after a lost answer is acknowledged even if the recipient has since gone.
      const delivered = async (): Promise<{ message: { id: string; to: string } } | null> => {
        const message = db.peerMail.getPeerMailMessage(params.messageId)
        if (!message) {
          return null
        }
        const conversation = db.peerMail.getPeerMailConversation(message.conversation_id)
        if (
          message.conversation_id !== params.conversationId ||
          conversation?.peer_fingerprint !== peerFingerprint
        ) {
          throw new OrchestrationError(
            'request_mismatch',
            `Message ${params.messageId} already belongs to another conversation. Nothing was delivered.`,
            NOTHING_DELIVERED
          )
        }
        const receipt = botReceipt()
        const stored = db.inbox.getMessageById(params.messageId)
        // A retry reads the hold again; bot mail reports none, as its first answer did, and read mail is held no longer.
        return !stored || db.botRequests.getBotRequest(params.messageId)
          ? receipt
          : withDeliveryHoldWarning(receipt, runtime, db, stored.to_handle, stored.read !== 0)
      }
      // A replay needs no routing, so it never waits on the recipient's preparation.
      const replayed = await delivered()
      if (replayed) {
        return replayed
      }
      const senderForSnapshot =
        teammate !== null ? stripPeerMailSenderBotIdentity(params.sender) : params.sender
      const runtimeId = runtime.parts.host.getRuntimeId()
      const senderSnapshot = peerMailSenderSnapshot(params.senderLabel, senderForSnapshot, {
        ownInstallationId: getPublishedHostDescriptor(runtimeId)?.installationId,
        teammate: teammate !== null
      })
      const routed = await deliverPeerMailToBot(
        runtime,
        params,
        peerFingerprint,
        senderSnapshot,
        teammate,
        undefined,
        uploadCaller
      ).catch(refused)
      if (routed === 'delivered') {
        return botReceipt()
      }
      const { to, body = params.body } = routed
      const landed = await storePeerMailForAgent(
        runtime,
        { ...params, to, body, peerFingerprint, senderSnapshot },
        delivered,
        // An older sending Orca ignores the warnings; the sender learns the mail waits unread.
        (stored, takenByWaiter) =>
          withDeliveryHoldWarning(
            { message: { id: params.messageId, to: params.to } },
            runtime,
            db,
            stored,
            takenByWaiter
          )
      ).catch(refused)
      if (landed) {
        return landed
      }
      return { message: { id: params.messageId, to: params.to } }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.peerMailPull',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: MEMBER_OWN },
    params: PeerMailPullParams,
    handler: async (params, ctx) => {
      const peerFingerprint = requireRuntimePairing(ctx)
      const asks = params.clientAsks
      // A paired computer taking asks listens for as long as its session's pulls keep coming.
      const listening =
        asks && ctx.pairedDeviceId
          ? clientAskPullStarted(
              ctx.runtime,
              {
                deviceId: ctx.pairedDeviceId,
                fingerprint: peerFingerprint,
                sharedBotId: workspaceTeammateOf(ctx)?.botId
              },
              asks
            )
          : null
      const seenAs = asks ? { clientAsks: { seenAs: peerFingerprint } } : {}
      try {
        if (asks && ctx.pairedDeviceId && asks.previousPairing) {
          settleReplacedClientPairing(ctx.runtime, {
            previousPairing: asks.previousPairing,
            currentFingerprint: peerFingerprint,
            installationId: asks.installationId,
            name: asks.name
          })
        }
        if (asks?.leave) {
          return { items: [], ...seenAs }
        }
        const clientEnvironment =
          asks && ctx.pairedDeviceId
            ? clientEnvironmentId(ctx.pairedDeviceId, asks.installationId)
            : null
        const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
        if (clientEnvironment && asks) {
          forgetReplacedClientPairing(db, asks.installationId, peerFingerprint)
        }
        const holdBack = new Set(params.holdBack)
        let items = pendingReplies(db, peerFingerprint, holdBack, clientEnvironment)
        const waitMs = Math.min(Math.max(params.waitMs ?? 0, 0), MAX_PULL_WAIT_MS)
        const deadline = Date.now() + waitMs
        // A wake is any queued change on this Orca, so one that queued nothing for this peer waits on.
        while (items.length === 0 && Date.now() < deadline && !ctx.signal?.aborted) {
          await waitForPeerMail(db.db, deadline - Date.now(), ctx.signal)
          items = pendingReplies(
            ctx.runtime.parts.orchestration.getOrchestrationDb(),
            peerFingerprint,
            holdBack,
            clientEnvironment
          )
        }
        return {
          ...(params.checkWorkerReports && !ctx.signal?.aborted
            ? {
                workerReports: await peerWorkerReports(
                  ctx.runtime.parts.orchestration.getOrchestrationDb(),
                  peerFingerprint
                )
              }
            : {}),
          items: items.map((item) => ({
            conversationId: item.dispatch_id,
            sequence: item.sequence,
            messageId: item.message_id,
            kind: item.kind,
            payload: item.payload
          })),
          ...seenAs
        }
      } finally {
        if (listening) {
          clientAskPullEnded(
            ctx.runtime,
            listening,
            ctx.signal?.aborted ? 'caller_gone' : 'answered'
          )
        }
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.peerMailAck',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: MEMBER_OWN },
    params: PeerMailAckParams,
    handler: (params, ctx) => {
      const peerFingerprint = requireRuntimePairing(ctx)
      const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
      for (const ack of params.acknowledgments) {
        const conversation = db.peerMail.getPeerMailConversation(ack.conversationId)
        if (!conversation || conversation.peer_fingerprint !== peerFingerprint) {
          continue
        }
        // Asks it took from this Orca's conversation with it, or replies it took home.
        const asks =
          conversation.role === 'home' && isClientEnvironment(conversation.environment_id)
        if (conversation.role !== 'peer' && !asks) {
          continue
        }
        db.relayAcks.acknowledgeFederationRelay({
          dispatchId: ack.conversationId,
          direction: asks ? 'to_worker' : 'to_home',
          throughSequence: ack.throughSequence
        })
      }
      if (params.readReports?.length) {
        try {
          settleReadPeerWorkerReports(db, peerFingerprint, params.readReports)
        } catch (error) {
          // Delivery is committed. A later pull can retry the read receipt independently.
          console.warn('[orchestration] Could not settle worker reports:', error)
        }
      }
      return { acknowledged: params.acknowledgments.length }
    }
  })
]
