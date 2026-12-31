import type { AgentListRow } from '../../agents/agent-list-rows'

type Sample = {
  chat: string
  /** Its project and computer. */
  origin: string
  agent: 'claude' | 'codex'
  state: 'waiting' | 'working' | 'done' | 'idle'
  minutesAgo: number
  pullRequest?: { number: number; state: 'open' | 'merged' }
}

const MINUTE = 60_000

export type SampleThread = Readonly<{ row: AgentListRow; origin: string }>

/** A made-up thread in the shape the Threads list draws. */
function sampleThread(sample: Sample, now: number): SampleThread {
  const at = now - sample.minutesAgo * MINUTE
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
    thread: { id: sample.chat, state: 'open', running: state === 'waiting' || state === 'working' },
    entry: {
      worktreeId: sample.chat,
      workspaceName: sample.chat,
      repo: '',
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
  return { row, origin: sample.origin }
}

/** The one that gets swiped, finished, and offered again. */
const FINISHED = 3

/** What needs you, then the rest by time, as the list has them. */
const SAMPLES: readonly Sample[] = [
  {
    chat: 'Keep focus on the card field',
    origin: 'acme-web · MacBook',
    agent: 'claude',
    state: 'waiting',
    minutesAgo: 4
  },
  {
    chat: 'Pick a page size for exports',
    origin: 'acme-api · Linux box',
    agent: 'codex',
    state: 'waiting',
    minutesAgo: 11
  },
  {
    chat: 'Retry failed Stripe events',
    origin: 'acme-api · Linux box',
    agent: 'codex',
    state: 'working',
    minutesAgo: 9
  },
  {
    chat: 'Boost exact title matches',
    origin: 'acme-web · MacBook',
    agent: 'claude',
    state: 'done',
    minutesAgo: 18,
    pullRequest: { number: 482, state: 'open' }
  },
  {
    chat: 'Rewrite the first three steps',
    origin: 'acme-app · Mac mini',
    agent: 'claude',
    state: 'working',
    minutesAgo: 26
  },
  {
    chat: 'Wait for the session cookie',
    origin: 'acme-web · MacBook',
    agent: 'codex',
    state: 'done',
    minutesAgo: 42,
    pullRequest: { number: 479, state: 'merged' }
  },
  {
    chat: 'Check contrast on muted text',
    origin: 'acme-app · Mac mini',
    agent: 'claude',
    state: 'idle',
    minutesAgo: 190
  }
]

/** Timed from when the announcement opens. */
export function sampleThreads(now: number) {
  const threads = SAMPLES.map((sample) => sampleThread(sample, now))
  return { threads, finished: threads[FINISHED], now }
}

export type SampleThreads = ReturnType<typeof sampleThreads>
