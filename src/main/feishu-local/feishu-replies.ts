import { createHash } from 'node:crypto'
import { translateMain } from '../i18n/main-i18n-instance'
import type { Binding } from './feishu-binding'
import type { FeishuStore } from './feishu-store-ops'
import type { FeishuGroupRoute } from './feishu-message'
import type { FeishuReply, FeishuReplyThread, FeishuTransport } from './feishu-transport'
import { addFeishuAckReaction } from './feishu-reactions'
export async function replyFeishu(
  api: Pick<FeishuTransport, 'reply'>,
  account: string,
  original: string,
  chat: string,
  message: FeishuReply,
  part: 'final' | 'progress' | 'file',
  thread?: FeishuReplyThread,
  partIndex = 0,
  partCount = 1
): Promise<void> {
  const key =
    part === 'final'
      ? partCount > 1
        ? [account, original, partIndex]
        : [account, original]
      : [account, original, part]
  const uuid = createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 48)
  await (thread
    ? api.reply(original, chat, message, uuid, thread)
    : api.reply(original, chat, message, uuid))
}

/** Raw post content keeps external image references from being fetched. */
export function finalFeishuMessage(text: string): { type: 'post' | 'text'; content: unknown } {
  if (!text.trim() || text.includes('![') || /<img\b/i.test(text)) {
    return { type: 'text', content: { text } }
  }
  return { type: 'post', content: { zh_cn: { title: '', content: [[{ tag: 'md', text }]] } } }
}
/** Progress is best effort: reserve once before posting so a lost receipt cannot repeat the notice. */
export async function acknowledgeFeishuMessage(
  api: Pick<FeishuTransport, 'reply' | 'addReaction'>,
  inbox: FeishuStore,
  b: Binding,
  mid: string,
  signal: AbortSignal,
  active: () => boolean,
  group?: FeishuGroupRoute
): Promise<void> {
  const chat = group?.chatId ?? b.chat
  if (!chat || signal.aborted || !active()) {
    return
  }
  if (api.addReaction) {
    const result = await addFeishuAckReaction(api, inbox, b.account, mid, signal, active)
    if (result === 'definitive-failed' && !signal.aborted && active()) {
      await replyFeishu(
        api,
        b.account,
        mid,
        chat,
        {
          type: 'text',
          content: {
            text: group
              ? translateMain(
                  'bots.feishu.reactionFallbackGroup',
                  'Received in Orca. I’ll reply to this message when it’s done.'
                )
              : translateMain(
                  'bots.feishu.reactionFallbackDm',
                  'Received in Orca. I’m working on this.'
                )
          }
        },
        'progress',
        group
      ).catch(() => {})
    }
    return
  }
  if (!(await inbox.takeProgress(b.account, mid)) || !active()) {
    return
  }
  await replyFeishu(
    api,
    b.account,
    mid,
    chat,
    {
      type: 'text',
      content: {
        text: group
          ? translateMain(
              'bots.feishu.receiptGroup',
              'CLI connection: received in Orca. I’ll reply to this message when it’s done.'
            )
          : translateMain(
              'bots.feishu.receiptDm',
              'CLI connection: received in Orca. I’m working on this.'
            )
      }
    },
    'progress',
    group
  ).catch(() => {})
}

/** At most one busy notice per sender a minute, so a flood cannot turn into a reply flood. */
export async function notifyFeishuBusy(
  api: Pick<FeishuTransport, 'reply'>,
  inbox: Pick<FeishuStore, 'claimBusyNotice'>,
  b: Binding,
  mid: string,
  chat: string,
  sender: string,
  group?: FeishuGroupRoute
): Promise<void> {
  if (!(await inbox.claimBusyNotice(b.account, sender, Date.now()))) {
    return
  }
  await replyFeishu(
    api,
    b.account,
    mid,
    group?.chatId ?? chat,
    {
      type: 'text',
      content: {
        text: group
          ? translateMain(
              'bots.feishu.busyGroup',
              'Orca is handling as many group messages as it can right now. Please try again later.'
            )
          : translateMain(
              'bots.feishu.busyDm',
              'Orca is busy right now. Please try again in a minute.'
            )
      }
    },
    'progress',
    group
  ).catch(() => {})
}
