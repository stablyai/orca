import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  CONNECTOR_TURN_ACTIVITY_LIMITS,
  type ConnectorTurnActivity,
  type ConnectorTurnActivityStep
} from '#shared/connectors/connector-turn-activity-contract'
import {
  connectorTurnActivityLine,
  connectorTurnActivityStepTitle,
  type ConnectorTurnCommand
} from '#shared/connectors/connector-turn-activity-line'
import {
  nativeChatTaskListTool,
  type NativeChatTaskList
} from '#shared/native-chat/input/task-lists/native-chat-task-list'
import { isCommandToolName } from '#shared/native-chat/tools/native-chat-tool-activity'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import type { ConversationPane } from './external-conversation-types'

// A thread's status is one message edited in place: slower than its source's edit limit, and slow
// enough that a burst of quick tools shows as its last.
export const TURN_ACTIVITY_MIN_GAP_MS = 3_000

export type ActivityEvent = ConversationPane & ConnectorTurnActivity

// Only what telling reads, so anything that knows these can stand in for a chat's row and link.
type ActivityRow = Pick<AgentStatusIpcPayload, 'state' | 'mainAgent' | 'toolName' | 'toolInput'>
type ActivityLink = {
  link: Pick<ExternalConversationLink, 'source' | 'externalId' | 'paneKey' | 'sessionId'>
  workspace: { worktreeId: string }
}

type Told = { turnId: number; said: string; at: number; steps?: ConnectorTurnActivityStep[] }

function stepsOf(list: NativeChatTaskList | null): ConnectorTurnActivityStep[] | undefined {
  const { translateNotification } = getRuntimeDesktopSurface()
  const steps = list?.tasks
    .slice(0, CONNECTOR_TURN_ACTIVITY_LIMITS.maxActivitySteps)
    .map((task) => ({
      title: connectorTurnActivityStepTitle(task.content, translateNotification),
      status:
        task.status === 'completed' || task.status === 'in_progress'
          ? task.status
          : ('pending' as const)
    }))
  return steps?.length ? steps : undefined
}

/**
 * What each told turn is doing now, told to its conversation as the status row changes: at once
 * when the last word is old enough, else once the gap has passed, as whatever the row says then.
 * A turn that ended is no longer told, so a word still waiting for its gap never goes. Its plan is
 * read when the agent writes it, and told with every word after.
 */
export class ConversationTurnActivity {
  private readonly told = new Map<string, Told>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly planRead = new Map<string, { key: string; running: boolean }>()
  // Each chat's newest plan read, numbered across the teller's whole life (a cleared teller is
  // watched again): one that answers after a later one began is out of date.
  private readonly planReads = new Map<string, number>()
  private planReadCount = 0

  constructor(
    private readonly deps: {
      emit: (event: ActivityEvent) => void
      readHookRow: (paneKey: string) => ActivityRow | null
      /** The chat's running turn, once its conversation was told it started. */
      toldTurn: (paneKey: string) => number | null
      linkedFor: (paneKey: string) => ActivityLink | null
      /** The command the row's tool runs; the row holds only its preview. */
      turnCommand?: (sessionId: string) => ConnectorTurnCommand | undefined
      planWrite?: (sessionId: string) => { revision: string; running: boolean } | undefined
      /** The plan the chat's running turn last wrote (its todo list); null with none. */
      turnPlan?: (sessionId: string) => Promise<NativeChatTaskList | null>
      now?: () => number
    }
  ) {}

  observe(paneKey: string, planRevision?: string): void {
    const turnId = this.deps.toldTurn(paneKey)
    if (
      planRevision &&
      (turnId === null || this.planRead.get(paneKey)?.key === `${turnId}:${planRevision}`)
    ) {
      return
    }
    const linked = turnId === null ? null : this.deps.linkedFor(paneKey)
    if (turnId === null || !linked) {
      this.forget(paneKey)
      return
    }
    const row = this.deps.readHookRow(paneKey)
    if (!row || (row.mainAgent ?? row).state !== 'working') {
      return
    }
    this.readPlan(paneKey, turnId, linked.link.sessionId, row)
    const command = this.deps.turnCommand?.(linked.link.sessionId)
    const { text, own } =
      connectorTurnActivityLine(
        row.toolName,
        row.toolInput,
        command,
        getRuntimeDesktopSurface().translateNotification
      ) ?? {}
    // By name too: a call's input can arrive after its name, and must not read as a new step.
    const isCommand = command !== undefined || isCommandToolName(row.toolName ?? '')
    const last = this.told.get(paneKey)
    const sameTurn = last?.turnId === turnId
    const steps = sameTurn ? last.steps : undefined
    const said = JSON.stringify([text, isCommand, own, steps])
    if (sameTurn ? last.said === said : text === undefined) {
      return
    }
    const now = (this.deps.now ?? Date.now)()
    const wait = sameTurn ? last.at + TURN_ACTIVITY_MIN_GAP_MS - now : 0
    if (wait > 0) {
      if (!this.timers.has(paneKey)) {
        this.timers.set(
          paneKey,
          setTimeout(() => {
            this.timers.delete(paneKey)
            this.observe(paneKey)
          }, wait)
        )
      }
      return
    }
    this.told.set(paneKey, { turnId, said, at: now, ...(steps ? { steps } : {}) })
    this.deps.emit({
      kind: 'activity',
      conversation: { source: linked.link.source, externalId: linked.link.externalId },
      worktreeId: linked.workspace.worktreeId,
      paneKey: linked.link.paneKey,
      turnId,
      ...(text === undefined ? {} : { text }),
      ...(isCommand ? { command: true } : {}),
      ...(own ? { own } : {}),
      ...(steps ? { steps } : {})
    })
  }

  /** The shown tool may have changed before the last plan write settled. */
  private readPlan(paneKey: string, turnId: number, sessionId: string, row: ActivityRow): void {
    const { turnPlan } = this.deps
    if (!turnPlan) {
      return
    }
    const previous = this.planRead.get(paneKey)
    const write = this.deps.planWrite?.(sessionId)
    if (write || nativeChatTaskListTool(row.toolName ?? '')) {
      const key = `${turnId}:${write?.revision ?? row.toolInput ?? ''}`
      if (previous?.key === key) {
        return
      }
      this.planRead.set(paneKey, { key, running: write?.running === true })
    } else {
      this.planRead.delete(paneKey)
      // A write can settle in the same journal update that starts the next tool.
      if (!previous?.running || !previous.key.startsWith(`${turnId}:`)) {
        return
      }
    }
    const read = ++this.planReadCount
    this.planReads.set(paneKey, read)
    const current = () =>
      this.planReads.get(paneKey) === read && this.deps.toldTurn(paneKey) === turnId
    void turnPlan(sessionId)
      // A transient read failure need not wait for another plan write. Retry only once.
      .catch(() => (current() ? turnPlan(sessionId) : null))
      .then((list) => {
        const last = this.told.get(paneKey)
        if (list === null || !current()) {
          return
        }
        // Held on the turn's last word (one never said yet waits as nothing said), then told. A
        // plan emptied is a plan gone: its steps stop being told.
        const { steps: _stale, ...kept } = { turnId, said: '', at: 0, ...last }
        const steps = stepsOf(list)
        this.told.set(paneKey, { ...kept, ...(steps ? { steps } : {}) })
        this.observe(paneKey)
      })
      .catch(() => {})
  }

  forget(paneKey: string): void {
    const timer = this.timers.get(paneKey)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.timers.delete(paneKey)
    }
    this.told.delete(paneKey)
    this.planRead.delete(paneKey)
    this.planReads.delete(paneKey)
  }

  clear(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.told.clear()
    this.planRead.clear()
    this.planReads.clear()
  }
}
