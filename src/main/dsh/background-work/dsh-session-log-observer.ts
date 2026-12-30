// DeepSeek Harness's ACP server reports none of this, so its session logs on this host are read.

import { dirname, join } from 'node:path'
import { isPlainRecord } from '#shared/validation/plain-record'
import { DSH_WORK_METHOD, type DshWorkReport } from '../../acp/acp-dialects/dsh-work-reports'
import type {
  AcpChildSessionObserver,
  AcpChildSessionObserverFactory
} from '../../acp/launch/acp-launch-observers'
import { resolveDshHomeForEnv } from '../dsh-configured-model'
import { canonicalDshLogInDir, DSH_TRANSCRIPT_IMPORT } from '../dsh-transcript-import'
import { DshBackgroundWork, isDshWorkRecord, MAX_CHILDREN } from './dsh-background-work'
import { DshChildLog } from './dsh-child-log'
import { DshSessionLogTail } from './dsh-session-log-tail'

const POLL_MS = 1_000
/** Between two looks at the logs while nobody looks at the chat. */
const UNSEEN_READ_MS = 5_000
const FIRST_POLL_MS = 250
/** An open goal alone changes only when a reply works on it. */
const GOAL_POLL_MS = 3_000
/** How long to look for the work a call has just started. */
const LOOK_FOR_WORK_MS = 20_000
const MAX_FAILURES = 5

const WORK_TOOLS = new Set(['subagent', 'subagent_fork', 'workflow', 'create_goal', 'update_goal'])

function startsWork(update: unknown): boolean {
  if (!isPlainRecord(update) || update.sessionUpdate !== 'tool_call') {
    return false
  }
  return (
    (typeof update.title === 'string' && WORK_TOOLS.has(update.title)) ||
    (isPlainRecord(update.rawInput) && update.rawInput.run_in_background === true)
  )
}

class DshSessionLogObserver implements AcpChildSessionObserver {
  private readonly log: DshSessionLogTail
  private readonly work: DshBackgroundWork
  private readonly children = new Map<string, DshChildLog>()
  private readonly closing = new AbortController()
  private readonly since: number
  /** An agent that kept running while Orca was closed can still be at work it started before. */
  private readonly keptRunning: boolean
  private skipped: Promise<void> | undefined
  private sessionDir: string | null = null
  private started: boolean
  private paused = false
  private reading = false
  private lookUntil = 0
  private readAt = 0
  private failures = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly input: Parameters<AcpChildSessionObserverFactory>[0]) {
    const { providerSessionId, launch, reopening, deferred, now } = input
    this.since = reopening ? now() : 0
    this.keptRunning = reopening === true && deferred !== true
    this.started = deferred !== true
    const store = join(resolveDshHomeForEnv(launch.env), 'sessions')
    this.log = new DshSessionLogTail(async () => {
      const path = await DSH_TRANSCRIPT_IMPORT.findTranscript({
        providerSessionId,
        store,
        launchEnv: launch.env,
        workspaceCwd: launch.cwd ?? ''
      })
      this.sessionDir = path && dirname(path)
      return path
    }, this.closing.signal)
    this.work = new DshBackgroundWork(this.emit, (childId, label) => this.follow(childId, label), {
      since: this.since,
      running: this.keptRunning
    })
    if (this.keptRunning) {
      this.look()
    }
  }

  observeUpdate(update: unknown): void {
    if (startsWork(update)) {
      this.look()
    }
  }

  start(): void {
    this.started = true
    if (this.input.reopening && !this.keptRunning) {
      // A fresh process works on nothing yet, so its log's past is never read.
      this.skipped = this.log.skip().catch(() => undefined)
    }
    this.schedule()
  }

  pause(): void {
    this.paused = true
    this.schedule()
  }

  resume(): void {
    this.paused = false
    this.schedule()
  }

  dispose(): void {
    this.closing.abort()
    this.schedule()
    this.children.clear()
  }

  private look(): void {
    this.lookUntil = this.input.now() + LOOK_FOR_WORK_MS
    this.failures = 0
    this.schedule(FIRST_POLL_MS)
  }

  private follow(childId: string, label: string | undefined): void {
    const parent = this.sessionDir && dirname(this.sessionDir)
    // The id names a folder beside the parent's.
    if (!parent || this.children.size >= MAX_CHILDREN || !/^[\w-]+$/.test(childId)) {
      return
    }
    const { signal } = this.closing
    const rootSessionId = this.input.providerSessionId
    this.children.set(
      childId,
      new DshChildLog(
        { rootSessionId, agentId: childId, ...(label ? { label } : {}) },
        new DshSessionLogTail(() => canonicalDshLogInDir(join(parent, childId)), signal),
        this.since,
        this.emit,
        this.input.now() + LOOK_FOR_WORK_MS
      )
    )
  }

  private pollDelay(): number | null {
    const idle = !this.started || this.paused || this.failures >= MAX_FAILURES
    if (this.closing.signal.aborted || idle) {
      return null
    }
    // Only a read begun after the window has seen all of it.
    const looking = this.readAt < this.lookUntil
    const busy = this.work.running || this.children.size > 0 || looking
    return busy ? POLL_MS : this.work.hasGoal ? GOAL_POLL_MS : null
  }

  private schedule(soonest = Infinity): void {
    const delay = this.pollDelay()
    if (delay === null) {
      clearTimeout(this.timer)
      this.timer = undefined
    } else if (!this.reading) {
      this.timer ??= setTimeout(() => void this.poll(), Math.min(delay, soonest))
      this.timer.unref?.()
    }
  }

  private async poll(): Promise<void> {
    this.timer = undefined
    const now = this.input.now()
    if (this.input.shown?.() === false && now - this.readAt < UNSEEN_READ_MS) {
      this.schedule()
      return
    }
    this.readAt = now
    this.reading = true
    try {
      await this.skipped
      this.closing.signal.throwIfAborted()
      await this.log.read(isDshWorkRecord, (record) => this.work.apply(record))
      this.failures = 0
    } catch {
      this.failures += 1
    }
    if (!this.closing.signal.aborted) {
      this.work.settle()
    }
    for (const [childId, child] of this.children) {
      // One unreadable log ends only its own subagent.
      if (!(await child.read(this.input.now()).catch(() => child.lost()))) {
        this.children.delete(childId)
      }
    }
    this.reading = false
    this.schedule()
  }

  private readonly emit = (report: DshWorkReport): void => {
    if (!this.closing.signal.aborted) {
      this.input.emit(DSH_WORK_METHOD, report)
    }
  }
}

export const observeDshSessionLog: AcpChildSessionObserverFactory = (input) =>
  new DshSessionLogObserver(input)
