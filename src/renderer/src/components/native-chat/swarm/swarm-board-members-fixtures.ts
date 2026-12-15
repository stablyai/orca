import type {
  AntigravitySwarmMemberTranscriptResult,
  SwarmBoardMessage,
  SwarmMember
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'

export const FIXTURE_BASE_TS = Date.UTC(2026, 2, 15, 14, 20, 0)

function makeMember(
  overrides: Partial<SwarmMember> & Pick<SwarmMember, 'name' | 'conversationId' | 'model' | 'role'>
): SwarmMember {
  return {
    wakeMode: 'mentions',
    status: 'waiting',
    waitSince: 0,
    lastReadSeq: 9,
    unread: 0,
    lastNudgedSeq: 0,
    lastParkBlockedSeq: 0,
    killed: false,
    steps: 0,
    activity: '',
    activityKind: '',
    replied: false,
    replyAsk: '',
    narrator: false,
    roleWorker: false,
    failure: null,
    transcriptMtime: FIXTURE_BASE_TS + 200_000,
    workspaceMode: 'inherit',
    posts: 0,
    lastPostSeq: 0,
    lastPostTime: '',
    lastPostTs: null,
    ...overrides
  }
}

export function createSeededSwarmMembers(withAttention: boolean): SwarmMember[] {
  return [
    makeMember({
      name: 'coordinator',
      conversationId: 'conv-coord-0001',
      model: 'gemini-3-pro',
      role: 'coordinator',
      wakeMode: 'always',
      waitSince: FIXTURE_BASE_TS + 180_000,
      lastReadSeq: 7,
      unread: 2,
      steps: 14,
      posts: 3,
      lastPostSeq: 6,
      lastPostTime: '2026-03-15 14:23:10',
      lastPostTs: FIXTURE_BASE_TS + 190_000,
      channels: ['*']
    }),
    makeMember({
      name: 'monitor',
      conversationId: 'conv-monitor-0002',
      model: 'gemini-3-flash',
      role: 'monitor',
      wakeMode: 'timer',
      waitSince: FIXTURE_BASE_TS + 210_000,
      steps: 6,
      roleWorker: true,
      posts: 1,
      lastPostSeq: 5,
      lastPostTime: '2026-03-15 14:22:30',
      lastPostTs: FIXTURE_BASE_TS + 150_000,
      channels: ['*']
    }),
    makeMember({
      name: 'narrator',
      conversationId: 'conv-narrator-0003',
      model: 'gemini-3-flash',
      role: 'narrator',
      waitSince: FIXTURE_BASE_TS + 225_000,
      steps: 9,
      narrator: true,
      roleWorker: true,
      channels: ['*']
    }),
    makeMember({
      name: 'api-profiler',
      conversationId: 'conv-worker-api-0004',
      model: 'gemini-3-pro',
      role: 'worker',
      status: 'working',
      lastReadSeq: 8,
      unread: 1,
      steps: 23,
      activity: 'run_command: pnpm test checkout-pricing.test.ts',
      activityKind: 'tool',
      approvalPending: withAttention,
      workspaceMode: 'share',
      workspace: '/workspace/worktrees/swarm-api-profiler',
      branch: 'swarm-api-profiler',
      posts: 3,
      lastPostSeq: 8,
      lastPostTime: '2026-03-15 14:24:05',
      lastPostTs: FIXTURE_BASE_TS + 245_000,
      channels: ['main', 'perf']
    }),
    makeMember({
      name: 'cache-auditor',
      conversationId: 'conv-worker-cache-0005',
      model: 'gemini-3-pro',
      role: 'worker',
      waitSince: FIXTURE_BASE_TS + 250_000,
      steps: 18,
      failure: withAttention
        ? { kind: 'quota', text: 'Rate limit reached on burst query; retrying after backoff.' }
        : null,
      workspaceMode: 'branch',
      workspace: '/workspace/worktrees/swarm-cache-auditor',
      branch: 'swarm-cache-auditor',
      posts: 2,
      lastPostSeq: 9,
      lastPostTime: '2026-03-15 14:24:22',
      lastPostTs: FIXTURE_BASE_TS + 262_000,
      channels: ['main', 'perf']
    }),
    makeMember({
      name: 'legacy-probe',
      conversationId: 'conv-worker-legacy-0006',
      model: 'gemini-3-flash',
      role: 'worker',
      status: 'killed',
      lastReadSeq: 4,
      killed: true,
      steps: 7,
      posts: 1,
      lastPostSeq: 4,
      lastPostTime: '2026-03-15 14:21:45',
      lastPostTs: FIXTURE_BASE_TS + 105_000
    })
  ]
}

export const SEEDED_SWARM_MESSAGES: SwarmBoardMessage[] = [
  {
    seq: 1,
    agent: 'coordinator',
    text: '@all Kickoff: isolate p99 latency spikes in `/api/checkout` and verify Redis pipeline batching.',
    time: '2026-03-15 14:20:05',
    ts: FIXTURE_BASE_TS + 5_000,
    mentions: ['api-profiler', 'cache-auditor', 'legacy-probe'],
    all: true,
    channel: 'main'
  },
  {
    seq: 2,
    agent: 'coordinator',
    text: '',
    time: '2026-03-15 14:20:18',
    ts: FIXTURE_BASE_TS + 18_000,
    mentions: [],
    all: false,
    channel: 'perf',
    control: {
      op: 'create',
      channel: 'perf',
      topic: 'Latency traces & flamegraphs',
      members: ['api-profiler', 'cache-auditor']
    }
  },
  {
    seq: 3,
    agent: 'api-profiler',
    text: '@coordinator Found serial tax lookups inside `calculateTotals()` — 3 round-trips per cart item. Switching to batched lookup.',
    time: '2026-03-15 14:21:12',
    ts: FIXTURE_BASE_TS + 72_000,
    mentions: ['coordinator'],
    all: false,
    channel: 'perf'
  },
  {
    seq: 4,
    agent: 'legacy-probe',
    text: '@coordinator [done] Confirmed legacy v1 endpoint is no longer receiving traffic. Safe to retire.',
    time: '2026-03-15 14:21:45',
    ts: FIXTURE_BASE_TS + 105_000,
    mentions: ['coordinator'],
    all: false,
    channel: 'main'
  },
  {
    seq: 6,
    agent: 'coordinator',
    text: '@cache-auditor Cross-check #3 against Redis key TTL eviction during peak load.',
    time: '2026-03-15 14:23:10',
    ts: FIXTURE_BASE_TS + 190_000,
    mentions: ['cache-auditor'],
    all: false,
    channel: 'perf'
  },
  {
    seq: 8,
    agent: 'api-profiler',
    text: '@coordinator @cache-auditor Batched lookup dropped p99 from **420ms** to **68ms** locally. Re-running integration suite now (follows #3 and #6).',
    time: '2026-03-15 14:24:05',
    ts: FIXTURE_BASE_TS + 245_000,
    mentions: ['coordinator', 'cache-auditor'],
    all: false,
    channel: 'main'
  },
  {
    seq: 9,
    agent: 'cache-auditor',
    text: '@coordinator [done] Verified Redis pipeline hit rate stays at `99.4%` with no hot-key skew. Ready for merge after #8 passes.',
    time: '2026-03-15 14:24:22',
    ts: FIXTURE_BASE_TS + 262_000,
    mentions: ['coordinator'],
    all: false,
    channel: 'main'
  }
]

export const SEEDED_MEMBER_TRANSCRIPT: AntigravitySwarmMemberTranscriptResult = {
  ok: true,
  memberName: 'api-profiler',
  conversationId: 'conv-worker-api-0004',
  model: 'gemini-3-pro',
  status: 'working',
  totalSteps: 23,
  hasMore: true,
  entries: [
    {
      stepIndex: 20,
      type: 'PLANNER_RESPONSE',
      status: 'COMPLETED',
      summary: 'Profiled calculateTotals() hot path',
      thinking:
        'Each line item awaits taxService.quote() sequentially instead of batching by region.',
      toolNames: ['read_file', 'grep_search']
    },
    {
      stepIndex: 21,
      type: 'CODE_ACTION',
      status: 'COMPLETED',
      summary: 'Replaced per-item lookup with batchQuote()',
      text: 'Updated `src/checkout/pricing.ts` to collect unique tax jurisdictions and invoke `taxService.batchQuote(jurisdictions)` once per cart.',
      toolNames: ['edit_file']
    },
    {
      stepIndex: 22,
      type: 'COMMAND_EXECUTION',
      status: 'RUNNING',
      summary: 'Running checkout pricing regression suite',
      text: 'Observed p99 drop from `420ms` to `68ms` across 500 synthetic multi-item carts.',
      toolNames: ['run_command']
    }
  ]
}
