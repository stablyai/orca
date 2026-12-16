import { randomBytes } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorPrompt } from '../../shared/connector-prompt-contract'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { dingTalkKey, readDingTalkKey, type DingTalkAddress } from './dingtalk-message'
import type { DingTalkOpenApi } from './dingtalk-open-api'
import type { DingTalkReplies } from './dingtalk-replies'

export type DingTalkConversationSeam = Pick<
  ExternalConversationSeam,
  'watch' | 'linkedChat' | 'replyTarget' | 'answer' | 'cancel' | 'start' | 'send'
>

type Turn = {
  turnId: number
  msgId: string
  prompt?: { id: string; options: string[]; code: string; expires: number }
}

export class DingTalkBridge {
  private readonly turns = new Map<string, Turn>()
  private release?: () => void

  constructor(
    private readonly seam: () => DingTalkConversationSeam | null,
    private readonly host: () => ExternalConversationHost,
    private readonly app: (installationId: string) =>
      | {
          api: DingTalkOpenApi
          replies: DingTalkReplies
          ownerStaffId?: string
        }
      | undefined
  ) {}

  start(): void {
    this.release ??= this.seam()?.watch(this.host(), (event) => {
      if (event.kind !== 'snapshot' && event.conversation.source === 'dingtalk') {
        void this.onEvent(event)?.catch(() => undefined)
      }
    })
  }

  stop(): void {
    this.release?.()
    this.release = undefined
    this.turns.clear()
  }

  async dispatch(
    address: DingTalkAddress,
    bot: Bot,
    sender: string,
    role: 'owner' | 'member',
    msgId: string,
    text: string
  ) {
    const seam = this.seam()
    const app = this.app(address.installationId)
    if (!seam || !app) {
      return
    }
    this.start()
    const key = dingTalkKey(address)
    const turn = this.turns.get(key.externalId)
    if (/^stop$/i.test(text)) {
      if (turn) {
        await seam.cancel(this.host(), key, msgId, turn.turnId)
      }
      return
    }
    const answer = /^(\d{1,2})\s+([0-9a-f]{8})$/i.exec(text)
    if (answer) {
      if (role === 'owner' && address.target.kind === 'dm') {
        await this.answer(address.installationId, answer[2].toLowerCase(), Number(answer[1]))
      }
      return
    }
    const delivery = await deliverLocalMessage(seam, this.host(), key, msgId, {
      target: { kind: 'bot', botId: bot.id },
      agent: bot.agent,
      prompt: text,
      asker: {
        userId: sender,
        role,
        place: {
          kind: address.target.kind === 'dm' ? 'direct_message' : 'channel',
          id: address.target.id
        },
        text,
        context: []
      },
      reply: { account: app.replies.account }
    })
    if (delivery.outcome === 'refused') {
      await app.api.sendMarkdown(address.target, 'Orca could not accept this request.')
    }
  }

  private async answer(installationId: string, code: string, option: number): Promise<void> {
    for (const [externalId, turn] of this.turns) {
      const prompt = turn.prompt
      if (
        prompt?.code !== code ||
        prompt.expires <= Date.now() ||
        readDingTalkKey(externalId)?.installationId !== installationId
      ) {
        continue
      }
      const optionId = prompt.options[option - 1]
      if (optionId) {
        turn.prompt = undefined
        await this.seam()?.answer(
          this.host(),
          { source: 'dingtalk', externalId },
          prompt.id,
          optionId
        )
      }
      return
    }
  }

  private onEvent(event: ConversationEvent): Promise<void> | undefined {
    const externalId = event.conversation.externalId
    const address = readDingTalkKey(externalId)
    const app = address && this.app(address.installationId)
    if (!app || !address) {
      return
    }
    const turn = this.turns.get(externalId)
    if (event.kind === 'turn-started' && event.deliveryId) {
      const msgId = event.deliveryId
      const sessionId = this.seam()?.linkedChat(event.conversation)?.sessionId
      this.turns.set(externalId, { turnId: event.at, msgId })
      app.replies.preview(address, msgId, () =>
        sessionId && this.seam()?.replyTarget(event.paneKey)?.answerDeliveryId === msgId
          ? (getStructuredAgentSessionHost()?.reads.connectorPreviewText(sessionId) ?? '')
          : ''
      )
    } else if (event.kind === 'prompt' && turn) {
      if (event.answered && turn.prompt?.id === event.prompt.promptId) {
        turn.prompt = undefined
      } else if (!event.answered && app.ownerStaffId && event.prompt.raisedBy !== 'orca') {
        return this.notifyPrompt(turn, event.prompt, app.api, app.ownerStaffId)
      }
    } else if (
      turn &&
      (event.kind === 'unlinked' || (event.kind === 'turn-ended' && event.turnId === turn.turnId))
    ) {
      this.turns.delete(externalId)
      app.replies.endPreview(turn.msgId)
    }
    return undefined
  }

  private async notifyPrompt(
    turn: Turn,
    prompt: ConnectorPrompt,
    api: DingTalkOpenApi,
    owner: string
  ) {
    if (
      prompt.kind === 'unsupported' ||
      turn.prompt?.id === prompt.promptId ||
      !prompt.options.length
    ) {
      return
    }
    const code = randomBytes(4).toString('hex')
    const options = prompt.options.slice(0, 10)
    turn.prompt = {
      id: prompt.promptId,
      options: options.map((option) => option.id),
      code,
      expires: Date.now() + 5 * 60_000
    }
    const title = prompt.kind === 'approval' ? (prompt.summary ?? prompt.tool) : prompt.question
    const choices = options.map((option, i) => `${i + 1}. ${option.label.slice(0, 80)}`).join('\n')
    const text = `${title.slice(0, 300)}\n\n${choices}\n\nReply with the option and code, for example \`1 ${code}\`.`
    await api.sendMarkdown({ kind: 'dm', id: owner }, text)
  }
}
