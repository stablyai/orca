import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type {
  GitFileStatus,
  GitStatusEntry
} from '../../../../../../shared/git/status/git-status-types'
import type { SessionUncommittedFile } from '../../../../../../shared/agent-status/session-uncommitted-changes'

export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

export type MockSessionSpec = {
  id: string
  agent: 'claude' | 'antigravity'
  title: string
  reply: string
  ageMs: number
  state?: AgentStatusEntry['state']
  toolName?: string
  toolInput?: string
  edited?: string[]
  cleaned?: string[]
}

const git = (
  path: string,
  status: GitFileStatus,
  area: GitStatusEntry['area'],
  added: number,
  removed: number
): GitStatusEntry => ({ path, status, area, added, removed })

export const MAIN_SESSIONS: readonly MockSessionSpec[] = [
  {
    id: 's1',
    agent: 'claude',
    title: 'Audit deprecated webhook endpoints',
    reply: 'Listed 6 unused endpoints ready for removal in the Q3 cleanup',
    ageMs: 7 * DAY_MS
  },
  {
    id: 's2',
    agent: 'antigravity',
    title: 'Sync callback retry logging',
    reply: 'Added idempotency checks and backoff logs; committed to branch',
    ageMs: 5 * DAY_MS,
    edited: ['src/webhooks/dispatcher.ts'],
    cleaned: ['src/webhooks/dispatcher.ts']
  },
  {
    id: 's3',
    agent: 'antigravity',
    title: 'Card callback schema validation',
    reply: 'Updated callback-handler and status-banner with strict schema checks',
    ageMs: 2 * DAY_MS,
    edited: [
      '/workspace/demo-platform/src/cards/callback-handler.ts',
      '/workspace/demo-platform/src/cards/card-schema.ts',
      '/workspace/demo-platform/src/cards/status-banner.tsx'
    ]
  },
  {
    id: 's4',
    agent: 'antigravity',
    title: 'V2 schema migration notes',
    reply: 'Compared column mappings across 6 core tables and wrote summary',
    ageMs: DAY_MS
  },
  {
    id: 's5',
    agent: 'antigravity',
    title: 'Fix cross-tenant role guard',
    reply: 'Patched null inheritance fallthrough in role-guard.ts',
    ageMs: 23 * HOUR_MS,
    edited: ['/workspace/demo-platform/src/auth/role-guard.ts']
  },
  {
    id: 's6',
    agent: 'antigravity',
    title: 'Thumbnail cache key analysis',
    reply: 'Traced CDN misses to width rounding; bucketed resolution keys help',
    ageMs: 17 * HOUR_MS
  },
  {
    id: 's7',
    agent: 'antigravity',
    title: 'Profile JWT verification latency',
    reply: 'Flamegraph shows repeated JWKS parsing; a 5-minute cache cuts p95',
    ageMs: 17 * HOUR_MS
  },
  {
    id: 's8',
    agent: 'antigravity',
    title: 'Quota reservation rollback',
    reply: 'Implemented rollback guard and unit tests, removed old ledger types',
    ageMs: HOUR_MS,
    edited: [
      'src/billing/quota-reservation.ts',
      'src/billing/quota-rollback.ts',
      'src/billing/quota-reservation.test.ts',
      'src/billing/ledger-types.ts'
    ]
  },
  {
    id: 's9',
    agent: 'antigravity',
    title: 'Verify diff ignore rules',
    reply: 'Confirmed build artifacts are excluded from git diff stats',
    ageMs: 4 * HOUR_MS
  },
  {
    id: 's10',
    agent: 'antigravity',
    title: 'Review DTO serializer decorators',
    reply: 'Checked all strict serialization guards; no missing annotations',
    ageMs: 6 * HOUR_MS
  },
  {
    id: 's11',
    agent: 'antigravity',
    title: 'OpenAPI response diff check',
    reply: 'Verified 12 new fields against server models with no breaking changes',
    ageMs: HOUR_MS
  },
  {
    id: 's12',
    agent: 'antigravity',
    title: 'Search ranking weight notes',
    reply: 'Summarized exact-title vs body recall benchmarks',
    ageMs: HOUR_MS
  },
  {
    id: 's13',
    agent: 'antigravity',
    title: 'Branch poller HTTP backoff',
    reply: 'Adding jittered retry logic to http-retry.ts',
    ageMs: MINUTE_MS,
    state: 'working',
    toolName: 'edit_file',
    toolInput: 'src/git/http-retry.ts',
    edited: ['src/git/branch-poller.ts', 'src/git/http-retry.ts']
  }
]

export const CHILD_SESSIONS: readonly MockSessionSpec[] = [
  {
    id: 'c1',
    agent: 'antigravity',
    title: 'Fix nested role cache eviction',
    reply: 'Fixed invalidation ordering in inherit.ts and acl-cache.ts',
    ageMs: 3 * HOUR_MS,
    edited: ['src/permissions/inherit.ts', 'src/permissions/acl-cache.ts']
  },
  {
    id: 'c2',
    agent: 'claude',
    title: 'Review ACL integration gaps',
    reply: 'Listed 4 missing boundary cases for the policy test suite',
    ageMs: DAY_MS
  }
]

export const CLEAN_SESSIONS: readonly MockSessionSpec[] = [
  {
    id: 'd1',
    agent: 'claude',
    title: 'Document API error codes',
    reply: 'Updated docs/api-errors.md and committed',
    ageMs: 3 * HOUR_MS,
    edited: ['docs/api-errors.md']
  }
]

export const MAIN_GIT_STATUS: GitStatusEntry[] = [
  git('src/cards/callback-handler.ts', 'modified', 'unstaged', 42, 11),
  git('src/cards/card-schema.ts', 'added', 'staged', 68, 0),
  git('src/cards/status-banner.tsx', 'untracked', 'untracked', 35, 0),
  git('src/auth/role-guard.ts', 'modified', 'unstaged', 14, 6),
  git('src/billing/quota-reservation.ts', 'modified', 'staged', 29, 8),
  git('src/billing/quota-rollback.ts', 'added', 'staged', 54, 0),
  git('src/billing/quota-reservation.test.ts', 'untracked', 'untracked', 91, 0),
  git('src/billing/ledger-types.ts', 'deleted', 'unstaged', 0, 23),
  git('src/git/branch-poller.ts', 'modified', 'unstaged', 19, 4),
  git('src/git/http-retry.ts', 'modified', 'unstaged', 12, 3)
]

export const CHILD_GIT_STATUS: GitStatusEntry[] = [
  git('src/permissions/inherit.ts', 'modified', 'unstaged', 21, 7),
  git('src/permissions/acl-cache.ts', 'modified', 'unstaged', 9, 2)
]

export const HOVER_PREVIEW_FILES: SessionUncommittedFile[] = MAIN_GIT_STATUS.slice(4, 8).map(
  ({ path, status, area, added, removed }) => ({ path, status, areas: [area], added, removed })
)
