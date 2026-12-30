// DeepSeek Harness's ACP server never reports subagents, workflows, background commands or its goal,
// so they are read from the session logs it writes on this host.

import { dirname, join } from 'node:path'
import { isPlainRecord } from '#shared/validation/plain-record'
import { DSH_WORK_METHOD, type DshWorkReport } from '../../acp/acp-dialects/dsh-work-reports'
import type {
  AcpChildSessionObserver,
  AcpChildSessionObserverFactory
} from '../../acp/launch/acp-launch-observers'
import { resolveDshHomeForEnv } from '../dsh-configured-model'
import { canonicalDshLogInDir, DSH_TRANSCRIPT_IMPORT } from '../dsh-transcript-import'
import { DshBackgroundWork, isDshWorkRecord } from './dsh-background-work'
import { DshChildLog } from './dsh-child-log'
import { DshSessionLogTail } from './dsh-session-log-tail'

const POLL_MS = 1_000
const FIRST_POLL_MS = 250
/** An open goal alone changes only when a reply works on it. */
const GOAL_POLL_MS = 3_000
/** How long to look for the work a call has just started. */
const LOOK_FOR_WORK_MS = 20_000
const MAX_CHILDREN = 64
const MAX_FAILURES = 5

const WORK_TOOLS = new Set([
  'subagent',
  'subagent_fork',
  'send_message',
  'workflow',
  'create_goal',
  'update_goal'
])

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
  private sessionDir: string | null = null
  private started: boolean
  private paused = false
  private disposed = false
  private reading = false
  private lookUntil = 0
  private failures = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly input: Parameters<AcpChildSessionObserverFactory>[0]) {
    const { providerSessionId, launch, now } = input
    const since = input.reopening ? now() : 0
    // An agent that kept running while Orca was closed can still be at work it started before.
    const keptRunning = input.reopening === true && input.deferred !== true
    const store = join(resolveDshHomeForEnv(launch.env), 'sessions')
    this.started = input.deferred !== true
    this.log = new DshSessionLogTail(async () => {
      const path = await DSH_TRANSCRIPT_IMPORT.findTranscript({
        providerSessionId,
        store,
        launchEnv: launch.env,
        workspaceCwd: launch.cwd ?? ''
      })
      this.sessionDir = path && dirname(path)
      return path
    })
    this.work = new DshBackgroundWork((childId, label) => this.follow(childId, label, since), {
      since,
      running: keptRunning
    })
    if (keptRunning) {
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
    this.disposed = true
    this.schedule()
    this.children.clear()
  }

  private look(): void {
    this.lookUntil = this.input.now() + LOOK_FOR_WORK_MS
    this.failures = 0
    this.schedule(FIRST_POLL_MS)
  }

  private follow(childId: string, label: string | undefined, since: number): void {
    const parent = this.sessionDir && dirname(this.sessionDir)
    // The id names a folder beside the parent's.
    if (!parent || !/^[\w-]+$/.test(childId)) {
      return
    }
    if (this.children.size >= MAX_CHILDREN) {
      const finished = [...this.children].find(([, child]) => !child.running)
      if (!finished) {
        return
      }
      this.children.delete(finished[0])
    }
    this.children.set(
      childId,
      new DshChildLog(
        {
          rootSessionId: this.input.providerSessionId,
          agentId: childId,
          ...(label ? { label } : {})
        },
        new DshSessionLogTail(() => canonicalDshLogInDir(join(parent, childId))),
        since,
        this.input.now() + LOOK_FOR_WORK_MS
      )
    )
  }

  private pollDelay(): number | null {
    if (this.disposed || !this.started || this.paused || this.failures >= MAX_FAILURES) {
      return null
    }
    const busy =
      this.work.running ||
      this.input.now() < this.lookUntil ||
      [...this.children.values()].some((child) => child.running)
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
    this.reading = true
    try {
      this.emit(this.work.apply(await this.log.read(isDshWorkRecord)))
      const looking = this.input.now() < this.lookUntil
      for (const child of this.children.values()) {
        // A finished subagent works again only once it is sent more.
        if (child.running || looking) {
          this.emit(await child.read(this.input.now()))
        }
      }
      this.failures = 0
    } catch {
      this.failures += 1
    } finally {
      this.reading = false
      this.schedule()
    }
  }

  private emit(reports: readonly DshWorkReport[]): void {
    for (const report of this.disposed ? [] : reports) {
      this.input.emit(DSH_WORK_METHOD, report)
    }
  }
}

export const observeDshSessionLog: AcpChildSessionObserverFactory = (input) =>
  new DshSessionLogObserver(input)
