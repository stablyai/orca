// Attach handler for Feishu / Lark local chat actions (reuses shared local validation & upload helpers).
import { basename } from 'node:path'
import type {
  ConnectorActionArgs,
  ConnectorActionResponse
} from '#shared/connector-action-contract'
import { botSentFilesText } from '#shared/bots/connectors/bot-sent-files'
import type { LocalActionContext } from '../local-connectors/chat-actions'
import { prepareLocalOutboundFile } from '../local-connectors/outbound-files'
import { prepareAnswerDelivery } from './lark-cards'
import { isLarkDefinite4xx, uploadLarkFileKey } from './lark-outbound-files'
import type { LarkMessageResult } from './lark-rest-client'
import { recordLarkSentReply } from './lark-topic-history'
import { abortedLarkAction, resolveBotLarkClient, type LarkActionHost } from './lark-action-context'
import {
  larkActionUuid,
  mapLarkActionError,
  stripNothingSent,
  type ParsedLarkRef
} from './lark-action-refs'
import { larkMentionText } from './lark-mentions'
import { larkDeliveryCard, sendTaggedLarkCard } from './lark-tagged-card'
import {
  checkNotLarkWaking,
  LarkActionAbortedError,
  larkPostedRef,
  noteLarkPost,
  resolveLarkDeliveryTarget,
  sendLarkToDestination
} from './lark-action-writes'

function withCommentAlreadyPosted(
  failure: Extract<ConnectorActionResponse, { ok: false }>
): Extract<ConnectorActionResponse, { ok: false }> {
  const note =
    failure.refusal === 'post_uncertain'
      ? 'The comment text was already posted; check the chat before resending the file.'
      : 'The comment text was already posted; send only the file.'
  return { ...failure, message: `${stripNothingSent(failure.message)} ${note}` }
}

function withCommentFileAlreadySent(
  failure: Extract<ConnectorActionResponse, { ok: false }>
): Extract<ConnectorActionResponse, { ok: false }> {
  const note =
    failure.refusal === 'post_uncertain'
      ? 'The full comment file was already sent; check the chat before retrying.'
      : 'The full comment file was already sent; do not resend it.'
  return { ...failure, message: `${stripNothingSent(failure.message)} ${note}` }
}

export async function handleLarkAttach(
  host: LarkActionHost,
  dest: ParsedLarkRef,
  label: string,
  args: ConnectorActionArgs,
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  const resolved = await resolveBotLarkClient(host, context.bot, dest.appId)
  if ('error' in resolved) {
    return { ok: false, refusal: 'not_connected', message: resolved.error }
  }
  const { client } = resolved
  const wakingRefusal = await checkNotLarkWaking(host, client, dest, context)
  if (wakingRefusal) {
    return wakingRefusal
  }
  if (!args.filePath) {
    return {
      ok: false,
      refusal: 'invalid_args',
      message: 'Pass --file <path> to attach. Nothing sent.'
    }
  }
  let commentFileSent = false
  let commentPosted = false
  let sendAttempted = false
  let note: string | undefined
  try {
    const target = await resolveLarkDeliveryTarget(host, client, dest)
    if ('ok' in target) {
      return target
    }
    const aborted = abortedLarkAction(context.signal)
    if (aborted) {
      return aborted
    }
    const fileName = args.upload?.name ?? basename(args.filePath)
    const prepared = await prepareLocalOutboundFile('lark', { path: args.filePath, name: fileName })
    if (!prepared.ok) {
      return {
        ok: false,
        refusal: prepared.refusal,
        message: `${prepared.message} Nothing sent.`
      }
    }
    const abortedAfterRead = abortedLarkAction(context.signal)
    if (abortedAfterRead) {
      return abortedAfterRead
    }
    const file = prepared.item
    const comment = args.text?.trim()
    if (comment) {
      const text = await larkMentionText(client, target, comment, { tagUnlisted: true })
      const delivery = await prepareAnswerDelivery(text)
      const abortedAfterLookup = abortedLarkAction(context.signal)
      if (abortedAfterLookup) {
        return abortedAfterLookup
      }
      if (delivery.mode === 'file_upload') {
        const uploaded = await client.uploadFile({
          fileName: delivery.fileName,
          fileType: 'stream',
          bytes: delivery.fileBytes
        })
        if (!uploaded.fileKey) {
          return {
            ok: false,
            refusal: 'refused',
            message: 'Feishu / Lark refused the long-reply attachment. Nothing sent.'
          }
        }
        const abortedBeforeCommentFile = abortedLarkAction(context.signal)
        if (abortedBeforeCommentFile) {
          return abortedBeforeCommentFile
        }
        // Send the full comment file first so a summary card never goes out claiming an attachment that failed.
        sendAttempted = true
        const textFile = await sendLarkToDestination(
          host,
          client,
          target,
          'file',
          { file_key: uploaded.fileKey },
          larkActionUuid(args.postId, 'tf'),
          context.signal
        )
        commentFileSent = true
        await noteLarkPost(host, dest, target, textFile, text.plain, context)
        if (context.signal?.aborted) {
          throw new LarkActionAbortedError()
        }
      }
      // Mark attempted before sending the comment so a 5xx/timeout returns post_uncertain, never "Nothing sent".
      sendAttempted = true
      const posted = await sendTaggedLarkCard(
        text,
        larkDeliveryCard(delivery),
        (card) =>
          sendLarkToDestination(
            host,
            client,
            target,
            'interactive',
            card,
            larkActionUuid(args.postId, 't'),
            context.signal
          ),
        context.signal
      )
      note = posted.note
      recordLarkSentReply(posted.sent.messageId, text.plain)
      if (!commentFileSent) {
        await noteLarkPost(host, dest, target, posted.sent, text.plain, context)
      }
      commentPosted = true
      if (context.signal?.aborted) {
        throw new LarkActionAbortedError()
      }
    }
    const sendAs = async (
      asImage: boolean
    ): Promise<LarkMessageResult | Extract<ConnectorActionResponse, { ok: false }>> => {
      let phase: 'upload' | 'send' = 'upload'
      try {
        const key = await uploadLarkFileKey(client, file, asImage)
        if (!key) {
          throw new Error(asImage ? 'empty_image_key' : 'empty_file_key')
        }
        const abortedBeforeSend = abortedLarkAction(context.signal)
        if (abortedBeforeSend) {
          return abortedBeforeSend
        }
        phase = 'send'
        sendAttempted = true
        return await sendLarkToDestination(
          host,
          client,
          target,
          asImage ? 'image' : 'file',
          asImage ? { image_key: key } : { file_key: key },
          larkActionUuid(args.postId, asImage ? 'i' : 'f'),
          context.signal
        )
      } catch (err) {
        if (err instanceof LarkActionAbortedError) {
          throw err
        }
        // Fall back from image to file only on upload failure or a definite 4xx; never on 5xx/timeout after send.
        if (asImage && (phase === 'upload' || isLarkDefinite4xx(err))) {
          return sendAs(false)
        }
        if (phase === 'upload') {
          return mapLarkActionError(err, { verb: 'attach', label })
        }
        throw err
      }
    }
    const sent = await sendAs(file.isImage)
    if ('ok' in sent) {
      return commentPosted ? withCommentAlreadyPosted(sent) : sent
    }
    await noteLarkPost(host, dest, target, sent, botSentFilesText([file]), context)
    return { ok: true, result: { target: { ref: larkPostedRef(dest, sent), label }, note } }
  } catch (error) {
    const mapped =
      error instanceof LarkActionAbortedError
        ? (abortedLarkAction(context.signal) ?? {
            ok: false as const,
            refusal: 'request_aborted',
            message: 'Request cancelled. Nothing sent.'
          })
        : mapLarkActionError(error, { verb: 'attach', label, isWrite: sendAttempted })
    if (commentPosted) {
      return withCommentAlreadyPosted(mapped)
    }
    return commentFileSent ? withCommentFileAlreadySent(mapped) : mapped
  }
}
