import type { AgentListRow } from '../../agents/agent-list-rows'

type Sample = {
  chat: string
  project: string
  computer: string
  agent: 'claude' | 'codex'
  state: 'waiting' | 'working' | 'done' | 'idle'
  minutesAgo: number
  pullRequest?: { number: number; state: 'open' | 'merged' }
}

const MINUTE = 60_000
/** The announcement loads as it is about to show, so its times read as now. */
export const drawnAt = Date.now()

export type SampleThread = Readonly<{ row: AgentListRow; origin: string }>

/** A made-up thread in the shape the Threads list draws. */
function sampleThread(sample: Sample): SampleThread {
  const at = drawnAt - sample.minutesAgo * MINUTE
  const { state } = sample
  const row: AgentListRow = {
    key: sample.chat,
    hostId: 'sample',
    title: sample.chat,
    forked: false,
    dotState: state,
    timeAt: at,
    placedAt: at,
    stale: false,
    offline: false,
    unread: state === 'done',
    place: 'open',
    clearable: false,
    depth: 0,
    workers: [],
    entry: {
      worktreeId: sample.chat,
      workspaceName: sample.chat,
      repo: sample.project,
      branch: 'main',
      pullRequest: sample.pullRequest,
      agent: {
        paneKey: sample.chat,
        parentPaneKey: null,
        state: state === 'idle' ? 'done' : state,
        agentType: sample.agent,
        prompt: sample.chat,
        taskTitle: null,
        displayName: null,
        lastAssistantMessage: null,
        toolName: null,
        toolInput: null,
        interrupted: false,
        stateStartedAt: at,
        updatedAt: at
      }
    }
  }
  return { row, origin: `${sample.project} · ${sample.computer}` }
}

/** The one that gets swiped, finished, and offered again. */
export const FINISHED = sampleThread({
  chat: 'Boost exact title matches',
  project: 'acme-web',
  computer: 'MacBook',
  agent: 'claude',
  state: 'done',
  minutesAgo: 18,
  pullRequest: { number: 482, state: 'open' }
})

/** What needs you, then the rest by time, as the list has them. */
export const THREADS: readonly SampleThread[] = [
  sampleThread({
    chat: 'Keep focus on the card field',
    project: 'acme-web',
    computer: 'MacBook',
    agent: 'claude',
    state: 'waiting',
    minutesAgo: 4
  }),
  sampleThread({
    chat: 'Pick a page size for exports',
    project: 'acme-api',
    computer: 'Linux box',
    agent: 'codex',
    state: 'waiting',
    minutesAgo: 11
  }),
  sampleThread({
    chat: 'Retry failed Stripe events',
    project: 'acme-api',
    computer: 'Linux box',
    agent: 'codex',
    state: 'working',
    minutesAgo: 9
  }),
  FINISHED,
  sampleThread({
    chat: 'Rewrite the first three steps',
    project: 'acme-app',
    computer: 'Mac mini',
    agent: 'claude',
    state: 'working',
    minutesAgo: 26
  }),
  sampleThread({
    chat: 'Wait for the session cookie',
    project: 'acme-web',
    computer: 'MacBook',
    agent: 'codex',
    state: 'done',
    minutesAgo: 42,
    pullRequest: { number: 479, state: 'merged' }
  }),
  sampleThread({
    chat: 'Check contrast on muted text',
    project: 'acme-app',
    computer: 'Mac mini',
    agent: 'claude',
    state: 'idle',
    minutesAgo: 190
  })
]
