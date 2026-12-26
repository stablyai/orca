import { setTimeout as wait } from 'node:timers/promises'
import {
  CloudChatTurnError,
  type CloudChatTurnEnd,
  type CloudChatTurnInput,
  type StartCloudChatTurn
} from '../bridge/cloud-chat-turn'
import type { ClaudeCloudProgram } from './claude-cloud-events'
import {
  claudeCloudEventsReader,
  claudeCloudQuestion,
  claudeCloudTool,
  readClaudeCloudNews
} from './claude-cloud-reply'
import { claudeCloudFailure, sendToClaudeCloudSession } from './claude-cloud-send'
import { claudeCloudSessionUrl, namesClaudeCloudSession } from './claude-cloud-session-id'
import { startClaudeCloudSession } from './claude-cloud-start'
import type { ClaudeCloudRow } from './claude-cloud-transcript'

const FIRST_READ_MS = 4_000
const READ_STEP_MS = 1_500
const LONGEST_WAIT_MS = 60_000
/** Reads that may fail in a row before the turn's outcome is reported as unknown. */
const MAX_MISSES = 5
/** How long Claude may take to read a message before the chat says it still waits. */
const UNREAD_AFTER_MS = 90_000
/** The same for a new session, whose environment is set up first. */
const UNSTARTED_AFTER_MS = 15 * 60_000
/** How long a session must stay idle to be done with a message it got while it was still busy. */
const IDLE_MS = 20_000
/**
 * How long Stop lets a running start or send finish. A start that is cut off loses the session's id,
 * and the next message would then begin a second session that knows nothing of the first.
 */
const STOP_GRACE_MS = 10_000
const MATCHED_CHARS = 60
/** Linux takes no longer single argument than 128 KB, and a session starts on one. */
const MAX_GOAL_BYTES = 120_000

const squeeze = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Each read runs Claude Code for some seconds, so a long turn is read less and less often. */
function pauseBefore(reads: number): number {
  return Math.min(FIRST_READ_MS + reads * READ_STEP_MS, LONGEST_WAIT_MS)
}

function checkGoal(text: string): void {
  if (namesClaudeCloudSession(text)) {
    throw new CloudChatTurnError(
      'failed',
      'This message is only a link to a cloud session. Add what Claude should do with it.'
    )
  }
  if (Buffer.byteLength(text) > MAX_GOAL_BYTES) {
    throw new CloudChatTurnError(
      'failed',
      'This conversation is too long to start a cloud session with. Start a new chat in the cloud instead.'
    )
  }
}

class ClaudeCloudTurn {
  private shown = 0
  private taken = false
  /** How the newest row ended a turn; null while Claude works. */
  private over: 'ended' | 'stopped' | null = null
  private question: string | null = null
  private readonly sentAt = Date.now()
  private newsAt: number | null = null

  constructor(
    private readonly program: ClaudeCloudProgram & { cwd: string; readerCwd: string },
    private readonly input: CloudChatTurnInput,
    private readonly signal: AbortSignal
  ) {}

  async run(): Promise<CloudChatTurnEnd> {
    let sessionId = this.input.threadId
    try {
      sessionId = await this.deliver(sessionId)
    } catch (error) {
      if (!this.signal.aborted) {
        throw error
      }
      if (!sessionId) {
        this.say(
          'Orca stopped before Claude named a cloud session. It may have started anyway, so look on claude.ai/code.'
        )
        return 'stopped'
      }
    }
    return this.follow(sessionId)
  }

  private async deliver(threadId: string | null): Promise<string> {
    const { text } = this.input
    const cutOff = new AbortController()
    this.signal.addEventListener('abort', () => setTimeout(() => cutOff.abort(), STOP_GRACE_MS), {
      once: true
    })
    if (threadId) {
      await sendToClaudeCloudSession(this.program, threadId, text, cutOff.signal)
      return threadId
    }
    checkGoal(text)
    const sessionId = await startClaudeCloudSession(this.program, text, cutOff.signal)
    this.input.onThread(sessionId)
    return sessionId
  }

  private async follow(sessionId: string): Promise<CloudChatTurnEnd> {
    const url = claudeCloudSessionUrl(sessionId)
    const read = claudeCloudEventsReader(
      { ...this.program, cwd: this.program.readerCwd },
      this.signal
    )
    let { readTo } = this.input
    let misses = 0
    for (let reads = 0; ; reads += 1) {
      const pause = this.over ? Math.min(pauseBefore(reads), IDLE_MS / 2) : pauseBefore(reads)
      await wait(pause, undefined, { signal: this.signal }).catch(() => undefined)
      let more = true
      while (more && !this.signal.aborted) {
        const news = await readClaudeCloudNews(read, sessionId, readTo)
        if (this.signal.aborted) {
          break
        }
        if (news.kind === 'refused') {
          misses += 1
          if (misses >= MAX_MISSES || news.lasting) {
            throw claudeCloudFailure(
              `Orca can’t read this cloud session right now. Claude may still be working: ${url}`,
              news.why
            )
          }
          break
        }
        misses = 0
        if (news.rows.length > 0) {
          this.newsAt = Date.now()
          news.rows.forEach((row) => this.show(row, url))
        }
        if (news.readTo && news.readTo !== readTo) {
          readTo = news.readTo
          this.input.onRead(readTo)
        }
        more = news.more
      }
      if (this.signal.aborted) {
        // Claude Code has no command that stops a cloud session.
        this.say(`Orca stopped waiting for this reply. Claude may still be working: ${url}`)
        return 'stopped'
      }
      const end = this.end(url)
      if (end) {
        return end
      }
    }
  }

  private end(url: string): CloudChatTurnEnd | null {
    if (this.answered()) {
      if (this.over === 'stopped') {
        throw new CloudChatTurnError(
          'failed',
          `This turn was stopped or failed in the cloud: ${url}`
        )
      }
      if (this.over) {
        return 'completed'
      }
      if (this.question !== null) {
        this.say(
          [this.question, `Claude waits for your answer on ${url}`].filter(Boolean).join('\n\n')
        )
        return 'question'
      }
    }
    const silent = this.input.unsettled ? this.newsAt === null : !this.taken
    const isNew = this.input.threadId === null
    if (silent && Date.now() - this.sentAt > (isNew ? UNSTARTED_AFTER_MS : UNREAD_AFTER_MS)) {
      this.say(
        isNew
          ? `The cloud session exists, but Claude hasn’t started on your message yet: ${url}`
          : `Claude has your message but hasn’t read it yet. If it asked you something, answer that first: ${url}`
      )
      return 'unread'
    }
    return null
  }

  /**
   * Whether the newest row belongs to this message. Claude files a message it gets while it works
   * before rows that were already read, and may then end its earlier turn first. So after an
   * unsettled turn only an idle session tells that it is done.
   */
  private answered(): boolean {
    return (
      this.taken ||
      (this.input.unsettled && this.newsAt !== null && Date.now() - this.newsAt >= IDLE_MS)
    )
  }

  private show(row: ClaudeCloudRow, url: string): void {
    this.question = claudeCloudQuestion(row)
    if (row.kind === 'ended' || row.kind === 'stopped') {
      this.over = row.kind
      return
    }
    if (row.kind === 'person') {
      // After an end, Claude was free to take it.
      this.taken ||= this.isOurs(row.text) && (!this.input.unsettled || this.over !== null)
    } else if (row.kind === 'claude') {
      this.say(row.cut ? `${row.text}\n\nThe rest of this reply is on ${url}` : row.text)
    } else if (row.kind === 'call') {
      this.input.onTool({ id: this.nextId(), ...claudeCloudTool(row) })
    } else {
      return
    }
    this.over = null
  }

  private isOurs(text: string): boolean {
    return (
      this.input.threadId === null ||
      squeeze(text).startsWith(squeeze(this.input.text).slice(0, MATCHED_CHARS))
    )
  }

  private say(text: string): void {
    if (text) {
      this.input.onMessage({ id: this.nextId(), text })
    }
  }

  private nextId(): string {
    this.shown += 1
    return String(this.shown)
  }
}

export function startClaudeCloudTurn(
  program: ClaudeCloudProgram & { cwd: string; readerCwd: string }
): StartCloudChatTurn {
  return (input) => {
    const stopping = new AbortController()
    return {
      ended: new ClaudeCloudTurn(program, input, stopping.signal).run(),
      stop: () => stopping.abort()
    }
  }
}
