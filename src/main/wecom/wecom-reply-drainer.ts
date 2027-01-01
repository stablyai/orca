// Durable reply outbox drainer for WeCom: markdown chunks, rate-limit spacing, resumable progress.
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import { WECOM_MAX_CONTENT_BYTES } from '#shared/connector-bot-wecom-contract'
import { errorMessage } from '#shared/errors/error-message'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import {
  leaveLineOutdated,
  notifyLocalLeaveLineTaken
} from '../external-conversations/external-conversation-leave-lines'
import {
  drainLocalReplies,
  localReplyText
} from '../external-conversations/local-connector-replies'
import {
  createLocalReplyBinding,
  discardLocalReplies,
  dropStaleBindingReplies,
  type DiscardableReplyJournal
} from '../local-connectors/disconnect-replies'
import {
  parseWeComConversationExternalId,
  wecomReplyAccount
} from '#shared/connectors/wecom-addressing'
import { WeComApiError, type WeComTransport } from './wecom-transport'
import { chunkWeComMarkdown } from './wecom-text'
import type { WeComStateStore } from './wecom-state-store'

const PAGE_ROWS = 50
const REMEMBERED_ANSWERS = 500
const CHUNK_DELAY_MS = 300
const BASE_RETRY_MS = 15_000
const NON_RETRY_FALLBACK_TEXT = '抱歉，这条回复未能成功发送，请重试或在 Orca 中查看。'

type Progress = { chunksSent: number; posted: boolean; lastFailureAt: number }
type ReplyBindingHandle = { bind: (id: string, bindingId?: string) => void; clear: () => void }
type LocalReplyFactory = () => DiscardableReplyJournal | null

/** Progress per (botWid, externalId, answerDeliveryId) so a retry after partial send never double-posts chunks. */
export class WeComAnswerProgress {
  private readonly map = new Map<string, Progress>()

  get(key: string): Progress {
    let entry = this.map.get(key)
    if (!entry) {
      entry = { chunksSent: 0, posted: false, lastFailureAt: 0 }
      this.map.set(key, entry)
      if (this.map.size > REMEMBERED_ANSWERS) {
        this.map.delete(this.map.keys().next().value!)
      }
    }
    return entry
  }

  delete(key: string): void {
    this.map.delete(key)
  }

  restore(botWid: string, entries: Record<string, { chunksSent: number; posted: boolean }>): void {
    for (const [answerKey, saved] of Object.entries(entries)) {
      const key = `${botWid}\0${answerKey}`
      const current = this.map.get(key)
      if (current && current.chunksSent >= saved.chunksSent && (!saved.posted || current.posted)) {
        continue
      }
      this.map.set(key, { ...saved, lastFailureAt: 0 })
    }
  }

  clearBot(botWid?: string): void {
    const prefix = botWid ? `${botWid}\0` : ''
    for (const key of this.map.keys()) {
      if (!botWid || key.startsWith(prefix)) {
        this.map.delete(key)
      }
    }
  }
}

export function isRetryableWeComSendError(error: unknown): boolean {
  if (error instanceof WeComApiError) {
    if (error.errcode === 45009 || error.errcode === 45011 || error.errcode === -1) {
      return true
    }
    return error.errcode === undefined || error.errcode >= 50000
  }
  return true
}

/** Whether more owed pages follow this page of `pageSize`. */
export function hasMoreOwedPages(pageLength: number, pageSize: number): boolean {
  return pageLength >= pageSize
}

type AnswerDeliveryInput = {
  externalId: string
  botWid: string
  fill: Parameters<typeof localReplyText>[0]
  transport: WeComTransport
  botName: string | undefined
  progress: Progress
  retryMs: number
  sleep: (ms: number) => Promise<void>
  isCurrent: () => boolean
  saveProgress: (chunksSent: number, posted: boolean) => Promise<void>
  onRetryableFailure: () => void
}

/** Delivers one answer's chunks; returns true only when the rows may be marked sent. */
export async function deliverWeComAnswer(input: AnswerDeliveryInput): Promise<boolean> {
  const {
    externalId,
    botWid,
    fill,
    transport,
    botName,
    progress,
    sleep,
    isCurrent,
    saveProgress,
    onRetryableFailure
  } = input
  const retryMs = input.retryMs
  if (progress.lastFailureAt > 0 && Date.now() - progress.lastFailureAt < retryMs) {
    onRetryableFailure()
    return false
  }
  const target = parseWeComConversationExternalId(externalId)
  const text = localReplyText(fill, botName)
  if (!text || !target || target.botWid !== botWid) {
    progress.posted = true
    return true
  }
  const chatType = target.kind === 'dm' ? 1 : 2
  const chunks = chunkWeComMarkdown(text, WECOM_MAX_CONTENT_BYTES)
  const startFrom = progress.chunksSent
  try {
    for (let i = startFrom; i < chunks.length; i += 1) {
      if (!isCurrent()) {
        return false
      }
      if (i > startFrom) {
        await sleep(CHUNK_DELAY_MS)
      }
      await transport.sendMsg(target.chatId, chatType, {
        msgtype: 'markdown',
        markdown: { content: chunks[i]! }
      })
      progress.chunksSent += 1
      await saveProgress(progress.chunksSent, false)
    }
    progress.posted = true
    await saveProgress(progress.chunksSent, true)
    return true
  } catch (error) {
    progress.lastFailureAt = Date.now()
    if (isRetryableWeComSendError(error)) {
      onRetryableFailure()
      throw error
    }
    const fallbackFailure = await transport
      .sendMsg(target.chatId, chatType, {
        msgtype: 'markdown',
        markdown: { content: NON_RETRY_FALLBACK_TEXT }
      })
      .then(() => null)
      .catch((failure: unknown) => failure)
    if (fallbackFailure === null || !isRetryableWeComSendError(fallbackFailure)) {
      // Answer and fallback are both permanently refused: settle instead of retrying forever.
      progress.chunksSent = 0
      progress.posted = true
      await saveProgress(0, true)
      return true
    }
    onRetryableFailure()
    throw fallbackFailure
  }
}

const delay = (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

export type WeComDrainerDeps = {
  journal: () => ConnectorReplyJournal | null
  getCredential: (botWid: string) => { installationId?: string } | undefined
  getTransport: (botWid: string) => WeComTransport | null
  getBotName: (botWid: string) => string | undefined
  sleep?: (ms: number) => Promise<void>
  isEnabled?: () => boolean
  retryBaseMs?: number
  stateStore?: WeComStateStore
  onRetry?: (botWid: string, delayMs: number) => void
}

export class WeComReplyDrainer {
  private readonly bindings = new Map<string, ReplyBindingHandle>()
  private readonly running = new Map<string, Promise<void>>()
  private readonly lastPassClean = new Set<string>()
  private readonly completedAnswers = new Set<string>()
  private readonly again = new Set<string>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly tokens = new Map<string, object>()
  private readonly progress = new WeComAnswerProgress()
  private readonly restoredBots = new Set<string>()
  private stopped = false

  constructor(private readonly deps: WeComDrainerDeps) {}

  start(): void {
    this.stopped = false
  }

  bind(botWid: string, installationId: string | undefined): void {
    if (this.stopped) {
      this.stopped = false
    }
    let binding = this.bindings.get(botWid)
    if (!binding) {
      const factory: () => LocalReplyFactory = () => () => this.deps.journal()
      binding = createLocalReplyBinding('wecom', factory)
      this.bindings.set(botWid, binding)
    }
    binding.bind(botWid, installationId)
  }

  stop(): void {
    this.stopped = true
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.tokens.clear()
    for (const binding of this.bindings.values()) {
      binding.clear()
    }
    this.bindings.clear()
    this.running.clear()
    this.again.clear()
    this.progress.clearBot()
    this.restoredBots.clear()
    this.lastPassClean.clear()
    this.completedAnswers.clear()
  }

  async clearBot(botWid: string, installationId?: string | null): Promise<void> {
    clearTimeout(this.timers.get(botWid))
    this.timers.delete(botWid)
    this.tokens.delete(botWid)
    this.progress.clearBot(botWid)
    this.restoredBots.delete(botWid)
    this.lastPassClean.delete(botWid)
    for (const k of this.completedAnswers) {
      if (k.startsWith(`${botWid}\0`)) {
        this.completedAnswers.delete(k)
      }
    }
    this.running.delete(botWid)
    this.again.delete(botWid)
    this.bindings.get(botWid)?.clear()
    this.bindings.delete(botWid)
    await this.deps.stateStore?.clearReplyProgress(botWid).catch(() => undefined)
    await discardLocalReplies(() => this.deps.journal(), wecomReplyAccount(botWid))
    void installationId
  }

  private async restoreProgress(botWid: string, token: object): Promise<boolean> {
    if (!this.deps.stateStore) {
      this.restoredBots.add(botWid)
      return true
    }
    if (this.restoredBots.has(botWid)) {
      // A later drain can still prune in-memory state; never let a read failure clear restoredBots.
      return true
    }
    try {
      const saved = await this.deps.stateStore.listReplyProgress(botWid)
      if (!this.stopped && this.tokens.get(botWid) === token) {
        this.progress.restore(botWid, saved)
        this.restoredBots.add(botWid)
        return true
      }
      return false
    } catch {
      return false
    }
  }

  kick(botWid?: string): void {
    if (this.stopped || (this.deps.isEnabled && !this.deps.isEnabled())) {
      return
    }
    const ids = botWid ? [botWid] : [...new Set([...this.tokens.keys(), ...this.running.keys()])]
    for (const id of ids) {
      void this.drain(id)
    }
  }

  noteBot(botWid: string): void {
    if (!this.tokens.has(botWid)) {
      this.tokens.set(botWid, {})
    }
    void this.drain(botWid)
  }

  /** Drains queued replies; resolves once the pass finishes (whether delivered or deferred). */
  async drain(botWid: string): Promise<void> {
    if (this.stopped || (this.deps.isEnabled && !this.deps.isEnabled())) {
      return
    }
    const running = this.running.get(botWid)
    if (running) {
      this.again.add(botWid)
      return running
    }
    const token = this.tokens.get(botWid) ?? {}
    this.tokens.set(botWid, token)
    const promise: Promise<void> = (async () => {
      do {
        this.again.delete(botWid)
        const clean = await this.runLoop(botWid, token)
        if (clean) {
          this.lastPassClean.add(botWid)
        } else {
          this.lastPassClean.delete(botWid)
        }
      } while (this.again.has(botWid) && !this.stopped && this.tokens.get(botWid) === token)
    })().finally(() => {
      if (this.running.get(botWid) === promise) {
        this.running.delete(botWid)
      }
      if (this.again.has(botWid) && !this.stopped && this.tokens.has(botWid)) {
        void this.drain(botWid)
      }
    })
    this.running.set(botWid, promise)
    return promise
  }

  /** Awaits a drain pass and reports whether the backlog settled without owed progress or retry. */
  async drainSettled(botWid: string): Promise<boolean> {
    await this.drain(botWid)
    return (
      !this.stopped &&
      this.lastPassClean.has(botWid) &&
      this.restoredBots.has(botWid) &&
      !this.timers.has(botWid)
    )
  }

  private async runLoop(botWid: string, token: object): Promise<boolean> {
    const journal = this.deps.journal()
    const transport = this.deps.getTransport(botWid)
    if (!journal || !transport || journal.readOnly) {
      return false
    }
    if (!(await this.restoreProgress(botWid, token))) {
      // Never deliver from chunk 0 on a failed read; defer and retry with backoff.
      this.scheduleRetry(botWid, this.deps.retryBaseMs ?? BASE_RETRY_MS, token)
      return false
    }
    if (this.tokens.get(botWid) !== token) {
      return false
    }
    const account = wecomReplyAccount(botWid)
    const installationId = this.deps.getCredential(botWid)?.installationId
    const isCurrent = () =>
      !this.stopped &&
      this.tokens.get(botWid) === token &&
      this.deps.getTransport(botWid) === transport
    const sleep = this.deps.sleep ?? delay
    const retryMs = this.deps.retryBaseMs ?? BASE_RETRY_MS
    const postedInRun = new Set<string>()
    let after: string | null = null
    let hadFailure = false
    for (;;) {
      if (!isCurrent()) {
        return false
      }
      let page: JournalConnectorReplyRow[]
      try {
        page = await journal.readOwed(account, after, PAGE_ROWS)
      } catch {
        this.scheduleRetry(botWid, retryMs, token)
        return false
      }
      const pageLength = page.length
      const isLastPage = !hasMoreOwedPages(pageLength, PAGE_ROWS)
      if (pageLength > 0) {
        after = page.at(-1)?.deliveryId ?? after
      }
      try {
        const filtered = await dropStaleBindingReplies(journal, page, installationId, isCurrent)
        if (!filtered) {
          return false
        }
        page = filtered
      } catch {
        this.scheduleRetry(botWid, retryMs, token)
        return false
      }
      await drainLocalReplies(
        journal,
        account,
        'wecom',
        page,
        async (first) => {
          if (!isCurrent()) {
            return false
          }
          const { externalId } = first.conversation
          const progressKey = `${externalId}\0${first.fill.answerDeliveryId}`
          if (leaveLineOutdated({ source: 'wecom', externalId }, first)) {
            this.forgetProgress(botWid, progressKey, `${botWid}\0${progressKey}`)
            postedInRun.add(progressKey)
            return true
          }
          if (postedInRun.has(progressKey)) {
            return true
          }
          const key = `${botWid}\0${progressKey}`
          const progress = this.progress.get(key)
          if (progress.posted) {
            postedInRun.add(progressKey)
            return true
          }
          const delivered = await deliverWeComAnswer({
            externalId,
            botWid,
            fill: first.fill,
            transport,
            botName: this.deps.getBotName(botWid),
            progress,
            retryMs,
            sleep,
            isCurrent,
            saveProgress: (chunksSent, posted) =>
              this.deps.stateStore?.saveReplyProgress(botWid, progressKey, {
                chunksSent,
                posted
              }) ?? Promise.resolve(),
            onRetryableFailure: () => {
              hadFailure = true
            }
          })
          if (delivered) {
            postedInRun.add(progressKey)
            this.completedAnswers.add(key)
          }
          return delivered
        },
        (error, first) => {
          hadFailure = true
          console.warn('[wecom-bridge] reply delivery failed; will retry', {
            botWid,
            deliveryId: first.deliveryId,
            error: errorMessage(error)
          })
        },
        (first) => {
          notifyLocalLeaveLineTaken(
            'wecom',
            first.conversation.externalId,
            first.fill.turnStartedAt
          )
        }
      )
      if (!isCurrent()) {
        return false
      }
      if (isLastPage) {
        break
      }
    }
    if (isCurrent() && !hadFailure) {
      for (const fullKey of this.completedAnswers) {
        if (!fullKey.startsWith(`${botWid}\0`)) {
          continue
        }
        const progressKey = fullKey.slice(botWid.length + 1)
        this.forgetProgress(botWid, progressKey, fullKey)
        this.completedAnswers.delete(fullKey)
      }
    }
    if (isCurrent()) {
      if (hadFailure) {
        this.deps.onRetry?.(botWid, retryMs)
        this.scheduleRetry(botWid, retryMs, token)
        return false
      }
      clearTimeout(this.timers.get(botWid))
      this.timers.delete(botWid)
      return true
    }
    return false
  }

  private forgetProgress(botWid: string, progressKey: string, fullKey: string): void {
    this.progress.delete(fullKey)
    void this.deps.stateStore?.clearReplyProgress(botWid, progressKey).catch(() => undefined)
  }

  private scheduleRetry(botWid: string, ms: number, token: object): void {
    if (this.stopped || this.timers.has(botWid) || this.tokens.get(botWid) !== token) {
      return
    }
    const timer = setTimeout(() => {
      this.timers.delete(botWid)
      void this.drain(botWid)
    }, ms)
    this.timers.set(botWid, timer)
  }
}
