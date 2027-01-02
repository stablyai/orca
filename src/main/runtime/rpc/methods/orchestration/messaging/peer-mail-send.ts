import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { prepareGroupMailBinding } from '../../../../../bots/groups/bot-group-peer-mail-binding'
import type { OrchestrationEntryCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationCompatibilityCallerAuthority } from '../../../../orchestration/terminal-authority/orchestration-compatibility-authority'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import {
  deliverPeerMail,
  peerMailMessageId,
  peerMailPairing,
  peerMailSender,
  peerMailSenderLabel,
  requirePeerMailServer
} from '../../../../orchestration/federation/peer-mail/peer-mail-delivery'
import type { RpcContext } from '../../../core'
import { parseBotAddress } from '../../../../../../shared/bot-roster'
import { recordReceiptBeforeNudge } from './mutation-replay-nudge'
import { peerMailLocalCaller } from './peer-mail-local-caller'
import { peerMailSendingAskers } from './peer-mail-sending-askers'
import { receivePeerQuestionNotice } from './receive-peer-question-notice'
import { sendClientAsk } from './client-ask-send'
import { clientAskCard } from './client-ask-card'
import { pairedServerLabel } from '../../../../orchestration/federation/paired-server-asks/paired-server-display-name'
import type { SendParams } from './send-params'
import {
  BOT_REQUEST_UNREAD_NOTE_PAIRED,
  sentRequestAwaitsWord
} from '../../../../../bots/requests/bot-request-pending-view'
import type { OrchestrationSendResult } from '#shared/orchestration/mailbox/orchestration-send-result'
import type { SendRecipientWarning } from './recipient-routing'
import { uploadPeerMailFiles } from './peer-mail-files'
import { PeerMailMessageType } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import {
  forgetPeerQuestionOut,
  recordPeerQuestionOut
} from '../../../../orchestration/federation/peer-mail/peer-questions-out'

const NOTHING_SENT = { effectsApplied: false } as const

function appliedNothing(error: unknown): boolean {
  const data = error instanceof OrchestrationError ? error.data : null
  return (
    typeof data === 'object' &&
    data !== null &&
    'effectsApplied' in data &&
    data.effectsApplied === false
  )
}

/** `send --on <server>`: this Orca carries the mail and keeps the conversation the replies come back on. */
export async function sendPeerMail(args: {
  params: z.infer<typeof SendParams> & { on: string }
  runtime: OrcaRuntimeService
  orchestrationCaller: OrchestrationEntryCaller | undefined
  attestedCaller: OrchestrationCompatibilityCallerAuthority | undefined
  orchestrationMutation: { callerFingerprint: string; requestId: string } | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
}): Promise<OrchestrationSendResult> {
  const { params, runtime } = args
  const to = params.to
  if (!to || /^(run|dispatch|task):/.test(to) || to.startsWith('@')) {
    throw new OrchestrationError(
      'invalid_argument',
      `--on sends to one agent or bot on that server: --to term_…, orca_session_id:… or bot:<name>${to ? `, not ${to}` : ''}. Nothing was sent.`,
      NOTHING_SENT
    )
  }
  const ordinaryType = PeerMailMessageType.safeParse(params.type ?? 'status')
  if (!ordinaryType.success) {
    throw new OrchestrationError(
      'invalid_argument',
      `--type ${params.type} requires Dispatch authority on its Run home. Send it through that Dispatch without --on. Nothing was sent.`,
      NOTHING_SENT
    )
  }
  const type = ordinaryType.data
  if (params.payload !== undefined) {
    throw new OrchestrationError(
      'invalid_argument',
      '--on carries a subject and body; payload fields such as --task-id or --report-path name work on this Orca only. Nothing was sent.',
      NOTHING_SENT
    )
  }
  const caller = peerMailLocalCaller({ ...args, from: params.from })
  const groupMailBinding = prepareGroupMailBinding(runtime, args.orchestrationCaller)
  const toBot =
    parseBotAddress(to) !== null || params.chat !== undefined || params.item !== undefined
  const hasNewChatLaunchOverride =
    params.agent !== undefined || params.model !== undefined || params.effort !== undefined
  const server = await requirePeerMailServer(
    runtime,
    params.on,
    toBot,
    type,
    hasNewChatLaunchOverride
  )
  const { sendingFor, recordAsk, onCard } = await peerMailSendingAskers(
    runtime,
    args.orchestrationCaller,
    caller,
    {
      ...params,
      to
    }
  )
  const conversation = runtime.parts.orchestration
    .getOrchestrationDb()
    .peerMail.openHomePeerMailConversation({
      environmentId: server.environmentId,
      peerFingerprint: peerMailPairing(server),
      localParty: caller.address,
      localPaneKey: caller.paneKey
    })
  const id = peerMailMessageId(args.orchestrationMutation)
  // An Orca from before files keeps the words and drops the files, so they go only where they're taken.
  const files = server.takesFiles ? params.files : undefined
  const attachments = await uploadPeerMailFiles(runtime, server, { ...params, files })
  const warnings: SendRecipientWarning[] =
    params.files?.length && !server.takesFiles
      ? [
          {
            code: 'files_not_sent',
            recipient: to,
            message: `${server.name}'s Orca needs an update to receive files, so the message went without them.`
          }
        ]
      : []
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const bindGroupMail = await groupMailBinding
  bindGroupMail(id)
  const forgetAsk = recordAsk(id, type, conversation.conversation_id)
  const keptForAnswer = type === 'question' || type === 'handoff'
  if (keptForAnswer) {
    // Kept until its answer or notice comes back, so an unpair can tell the asker none will;
    // recorded first, so an answer pulled before delivery returns still settles it.
    recordPeerQuestionOut(db, {
      messageId: id,
      conversationId: conversation.conversation_id,
      environmentId: server.environmentId,
      peerFingerprint: conversation.peer_fingerprint,
      asker: caller.address,
      threadId: params.threadId,
      handoff: type === 'handoff'
    })
  }
  let newChat: Awaited<ReturnType<typeof deliverPeerMail>>['newChat']
  try {
    const delivered = await deliverPeerMail(runtime, server, conversation, {
      id,
      to,
      senderLabel: peerMailSenderLabel(runtime, caller.address),
      subject: params.subject,
      body: params.body,
      type,
      priority: params.priority,
      threadId: params.threadId,
      chat: params.chat,
      agent: params.agent,
      model: params.model,
      effort: params.effort,
      item: params.item,
      attachments,
      sender: peerMailSender(runtime, caller.address),
      ...sendingFor,
      ...(onCard ? { card: true as const } : {})
    })
    warnings.push(...delivered.warnings)
    newChat = delivered.newChat
  } catch (error) {
    // A send that may have arrived keeps its records: its answer can still come.
    if (appliedNothing(error)) {
      forgetPeerQuestionOut(db, id)
      forgetAsk()
    }
    throw error
  }
  if (onCard) {
    clientAskCard({
      asker: caller.address,
      to,
      type,
      subject: params.subject,
      client: {
        installationId: server.environmentId,
        computer: pairedServerLabel(server).name
      },
      bots: runtime.parts.bots.pairedBotRosters
        .lastRead()
        .find((roster) => roster.environmentId === server.environmentId)?.bots
    }).write({ messageId: id })
  }
  return recordReceiptBeforeNudge(
    args.recordMutationReceipt,
    {
      message: { id, to },
      server: server.name,
      ...(newChat ? { newChat } : {}),
      ...(toBot && sentRequestAwaitsWord(type) ? { next: BOT_REQUEST_UNREAD_NOTE_PAIRED } : {}),
      ...(warnings.length > 0 ? { warnings } : {})
    },
    () => runtime.parts.mail.ensureOrchestrationPeerMailRelay(server.environmentId),
    { kind: 'federation', environmentId: server.environmentId }
  )
}

type SendInput = z.infer<typeof SendParams>

/** `send --on` goes to the paired server and `send --on-client` to a paired computer; every other
 *  send, and every replay, runs `send`. */
export function withPeerMailSend<R>(
  send: (params: SendInput, ctx: RpcContext) => Promise<R>
): (
  params: SendInput,
  ctx: RpcContext
) => Promise<R | OrchestrationSendResult | { expired: true }> {
  return async (params, ctx) => {
    const notice = receivePeerQuestionNotice(params, ctx)
    if (notice) {
      return notice
    }
    const { on, onClient } = params
    if ((on === undefined && onClient === undefined) || ctx.replayedMutationReceipt !== undefined) {
      return await send(params, ctx)
    }
    const attested = ctx.orchestrationCompatibilityCallerAuthority
    if (onClient !== undefined) {
      return sendClientAsk({
        params: { ...params, onClient },
        runtime: ctx.runtime,
        orchestrationCaller: ctx.orchestrationCaller,
        attestedCaller: attested?.terminalHandle === params.from ? attested : undefined,
        orchestrationMutation: ctx.orchestrationMutation,
        recordMutationReceipt: ctx.recordMutationReceipt
      })
    }
    if (on === undefined) {
      return await send(params, ctx)
    }
    return await sendPeerMail({
      params: { ...params, on },
      runtime: ctx.runtime,
      orchestrationCaller: ctx.orchestrationCaller,
      attestedCaller: attested?.terminalHandle === params.from ? attested : undefined,
      orchestrationMutation: ctx.orchestrationMutation,
      recordMutationReceipt: ctx.recordMutationReceipt
    })
  }
}
