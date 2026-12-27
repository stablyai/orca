// Sample rows for activity-inbox-v1.fixture.tsx: agents waiting, blocked and finished, and two bots.
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import { buildMessageEntries } from '../inbox/activity-inbox-message-entries'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import type { ActivityInboxEntry } from '../inbox/activity-inbox-entries'
import { activityInboxKind } from '../inbox/activity-inbox'
import type { Bot } from '../../../../../shared/bot-types'
import { mascotAvatar } from '../../../../../shared/bot-avatar'
import type {
  AgentStatusEntry,
  AgentStatusState,
  AgentType
} from '../../../../../shared/agent-status/contracts/agent-status-types'

export const now = Date.now()
export const MIN = 60_000

const REPO = {
  id: 'inbox-repo',
  path: '/projects/orca',
  displayName: 'orca',
  badgeColor: 'var(--muted-foreground)',
  addedAt: 0
}

type ThreadSpec = {
  id: string
  title: string
  preview: string
  agent: AgentType
  state: AgentStatusState
  outcome?: 'failure' | 'unconfirmed'
  minutesAgo: number
  unread: boolean
  workspace: string
  repo?: boolean
}

function thread(spec: ThreadSpec): AgentPaneThread {
  const paneKey = `inbox-${spec.id}:leaf`
  const at = now - spec.minutesAgo * MIN
  const entry: AgentStatusEntry = {
    state: spec.state,
    prompt: '',
    updatedAt: at,
    stateStartedAt: at,
    paneKey,
    stateHistory: [],
    agentType: spec.agent,
    ...(spec.outcome
      ? { mainAgent: { state: 'done' as const, outcome: spec.outcome, stateStartedAt: at } }
      : {})
  }
  const liveState = spec.state === 'waiting' || spec.state === 'blocked' ? spec.state : null
  return {
    paneKey,
    paneTitle: spec.title,
    worktree: {
      id: `inbox-wt-${spec.id}`,
      repoId: REPO.id,
      path: `/projects/orca/${spec.workspace}`,
      head: 'abc123',
      branch: spec.workspace,
      isBare: false,
      isMainWorktree: false,
      displayName: spec.workspace,
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    },
    repo: spec.repo === false ? null : REPO,
    tab: {
      id: `inbox-tab-${spec.id}`,
      ptyId: null,
      worktreeId: `inbox-wt-${spec.id}`,
      title: spec.agent,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    },
    agentType: spec.agent,
    currentAgentState: liveState,
    currentAgentEntry: liveState !== null ? entry : null,
    ...(liveState !== null ? {} : { paneEntry: entry }),
    responsePreview: spec.preview,
    latestTimestamp: at,
    latestEvent: null,
    events: [],
    unread: spec.unread
  }
}

// What v1 lists: agents waiting or blocked, and finished turns; only unread finishes show. Running agents never do.
export const THREADS = [
  thread({
    id: 'relay',
    title: 'Fix the relay reconnect timeout',
    preview: 'Allow `pnpm test:e2e --update-snapshots`?',
    agent: 'claude',
    state: 'blocked',
    minutesAgo: 1,
    unread: false,
    workspace: 'fix-relay-timeout'
  }),
  thread({
    id: 'mobile',
    title: 'Mobile tabs package',
    preview: 'Which test runner should the mobile package use: vitest (matches web) or jest?',
    agent: 'codex',
    state: 'waiting',
    minutesAgo: 6,
    unread: false,
    workspace: 'mobile-tabs'
  }),
  thread({
    id: 'resize',
    title: 'Flaky terminal resize test',
    preview: 'Fixed the flaky resize test and added a regression case.',
    agent: 'claude',
    state: 'done',
    minutesAgo: 2,
    unread: true,
    workspace: 'terminal-resize'
  }),
  thread({
    id: 'triage-chat',
    title: 'Triage today’s new Linear tickets',
    preview:
      'Tagged 14 new tickets and moved 3 to Needs triage. Two look like the same Windows relay bug.',
    agent: 'claude',
    state: 'done',
    minutesAgo: 9,
    unread: true,
    workspace: 'Triage bot',
    repo: false
  }),
  thread({
    id: 'lockfile',
    title: 'Audit the lockfile',
    preview: 'Context window ran out while reading pnpm-lock.yaml.',
    agent: 'codex',
    state: 'done',
    outcome: 'failure',
    minutesAgo: 40,
    unread: true,
    workspace: 'lockfile-audit'
  }),
  thread({
    id: 'copy',
    title: 'Settings copy to sentence case',
    preview: 'Renamed the settings sections to sentence case across 12 files.',
    agent: 'gemini',
    state: 'done',
    minutesAgo: 35,
    unread: false,
    workspace: 'ui-polish'
  })
]

export const triageBot: Bot = {
  ...fixtureCos,
  id: 'bot-triage',
  name: 'Triage bot',
  avatar: mascotAvatar('K2'),
  folderWorkspaceId: 'fw-triage'
}
export const releaseBot: Bot = {
  ...fixtureCos,
  id: 'bot-release',
  name: 'Release bot',
  avatar: mascotAvatar('R3'),
  folderWorkspaceId: 'fw-release'
}

function item(
  uid: string,
  number: number,
  title: string,
  gist: string,
  minutesAgo: number
): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the inbox row reads only these fields.
  return {
    uid,
    number,
    title,
    question: { eventId: `${uid}-q`, text: gist, gist },
    lastActivityAt: now - minutesAgo * MIN
  } as BotItem
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the inbox row reads only these fields.
const accessRequest = {
  requestId: 'req-1',
  hostId: 'local',
  botId: triageBot.id,
  source: 'slack',
  requester: { name: 'Priya', handle: 'priya' },
  createdAt: now - 40 * MIN,
  expiresAt: now + 3 * 60 * MIN
} as unknown as HostAccessRequest

const MESSAGES: OwnerMessage[] = [
  {
    id: 'question_1',
    kind: 'question',
    worktreeId: 'wt',
    paneKey: THREADS[0].paneKey,
    orcaSessionId: null,
    title: 'Merge the relay fix without a Windows check?',
    body: 'The fix passes on macOS and Linux. The Windows machine is down until Monday.\n\n- **Merge now:** users get the fix today; a Windows problem would show up only after release.\n- **Wait:** the release moves to Tuesday.\n\nI suggest waiting.',
    createdAt: now - 2 * MIN,
    agent: 'claude',
    model: 'claude-opus-5-5'
  },
  {
    id: 'note_1',
    kind: 'note',
    worktreeId: null,
    paneKey: null,
    orcaSessionId: null,
    title: 'The nightly export works again',
    body: 'The access token had expired. I renewed it and re-ran the three missed exports, so no data is missing.',
    createdAt: now - 18 * MIN,
    agent: 'codex',
    model: null
  }
]

/** The inbox as ActivityInbox builds it: one list, newest first. The Triage bot's finished chat turn is left out. */
const UNSORTED_ENTRIES: ActivityInboxEntry[] = [
  ...buildMessageEntries(MESSAGES, THREADS),
  ...THREADS.flatMap((entry): ActivityInboxEntry[] => {
    const kind = activityInboxKind(entry)
    if (!kind) {
      return []
    }
    const bot = entry.repo === null ? triageBot : null
    // A bot's finished turns are not listed; only what it needs from you is.
    if (bot && kind === 'outcome') {
      return []
    }
    return [
      {
        kind: 'agent',
        key: entry.paneKey,
        at: entry.latestTimestamp,
        thread: entry,
        ask: kind === 'ask',
        read: !entry.unread,
        bot
      }
    ]
  }),
  {
    kind: 'item',
    key: 'item-1',
    read: false,
    at: now - 4 * MIN,
    bot: triageBot,
    item: item('i1', 35, 'Windows relay drops after sleep', 'Merge these two tickets?', 4)
  },
  {
    kind: 'item',
    key: 'item-2',
    read: true,
    at: now - 12 * MIN,
    bot: triageBot,
    item: item('i2', 36, 'Crash on launch from Dock', 'Which release should this go in?', 12)
  },
  {
    kind: 'item',
    key: 'item-3',
    read: false,
    at: now - 22 * MIN,
    bot: releaseBot,
    item: item('i3', 12, 'Ship v1.4.2', 'Approve the release notes?', 22)
  },
  {
    kind: 'access',
    key: 'access-1',
    at: accessRequest.createdAt,
    request: accessRequest,
    bot: triageBot
  }
]

export const INBOX_ENTRIES = UNSORTED_ENTRIES.toSorted((a, b) => b.at - a.at)
