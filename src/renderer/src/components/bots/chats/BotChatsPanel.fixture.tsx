import { defineFixture } from '../../../component-fixtures/component-fixture'
import { BotPanelFrame } from '../../../component-fixtures/BotPanelFrame'
import {
  botPanelPage,
  fixtureChat,
  fixtureCos,
  stubBotPanel
} from '../../../component-fixtures/fixture-bot-panel'
import type { BotActivity } from '#shared/bots/work/bot-activity-model'
import type { BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { stubUsageLimitFeed } from '../../../component-fixtures/fixture-usage-limit-feed'
import {
  checkPhoneContinuation,
  resetPhoneContinuationStateForTests
} from '@/lib/bots/phone-continuation'

const now = Date.now()
const min = 60_000
const bot = { ...fixtureCos, name: 'Bot builder' }

const run = (
  key: string,
  title: string,
  branch: string,
  ago: number,
  extra: Partial<BotChatTreeWorker> = {}
): BotChatTreeWorker => ({
  key,
  title,
  branch,
  state: 'running',
  startedAt: now - ago,
  dispatchId: key,
  ...extra
})
const done = (
  key: string,
  title: string,
  branch: string,
  took: number,
  extra: Partial<BotChatTreeWorker> = {}
): BotChatTreeWorker => ({
  key,
  title,
  branch,
  state: 'done',
  startedAt: now - 3_600_000 - took,
  settledAt: now - 3_600_000,
  dispatchId: key,
  ...extra
})
const chat = fixtureChat
// The bot's page with its Chats tab open.
const chatsTab = (chatState: 'working' | null) => ({
  ...botPanelPage(true, chatState),
  rightSidebarTab: 'bot-chats' as const
})

const home = chat('home', 'Home Chat', {
  origin: 'home',
  tab: true,
  lastActiveAt: now - 4 * min,
  preview: 'Filed 2 bug reports and pinged #bots about the reply fix.',
  running: [
    run('w7', 'ENG-14275 Codex hook spawn', 'alice/eng-14275-codex-hooks', min, {
      state: 'unreachable',
      hostId: 'runtime:build-box'
    }),
    run('w1', 'Phone: one Bots list across computers', 'alice/phone-one-bots-list', 26 * min),
    run('w2', 'Paired bots PR 6: relay auth', 'alice/paired-bots-relay-auth', 9 * min, {
      state: 'needs-you',
      hostId: 'runtime:build-box'
    }),
    run('w3', 'Build: agy as a bot agent', 'alice/agy-bot-agent', 12 * min, {
      state: 'asking-bot'
    }),
    run('w4', 'Fix flaky relay reconnect test', 'fix/relay-reconnect-flake', 41 * min, {
      note: 'handed-over',
      dispatchId: undefined
    }),
    run('w5', 'Morning standup digest', '', 2 * min, {
      note: 'automation-terminal',
      branch: undefined,
      run: { automationId: 'a-digest', runId: 'r1' }
    }),
    run('w6', 'Zip import parser fix', 'alice/zip-import', 7 * min, { note: 'from-closed-chat' })
  ],
  finished: [
    done('f1', 'Check ux-designer’s Slack scopes', 'alice/slack-scope-check', 8 * min),
    done(
      'f2',
      'Paired bots PR 5: connectors on server',
      'alice/paired-bots-connector-setup',
      55 * min
    )
  ],
  finishedTotal: 8
})
const slack = chat('slack', 'Why ux-designer didn’t reply', {
  origin: 'slack',
  originLabel: '#ui-ux-design',
  live: 'needs-you',
  tab: true,
  lastActiveAt: now - min,
  running: [
    run('s1', 'Fix ux-designer reply routing', 'alice/fix-reply-routing', 12 * min),
    run('s2', 'Check #ui-ux-design membership', 'alice/fix-reply-routing', 3 * min)
  ]
})
const draft = chat('draft', 'Draft the 1.4.230 release notes', {
  live: 'replying',
  lastActiveAt: now
})
const rollout = chat('rollout', 'Paired bots rollout', {
  preview: 'Six PRs in flight; 2 merged this morning.',
  running: [
    run('r7', 'PR 7: server-side bot create', 'alice/paired-bots-create', 31 * min),
    run('r8', 'PR 8: connector sign-in on server', 'alice/paired-bots-signin', 28 * min),
    run('r9', 'PR 9: bot list sync', 'alice/paired-bots-list-sync', 22 * min, {
      hostId: 'runtime:build-box'
    }),
    run('r10', 'PR 10: avatar upload on server', 'alice/paired-bots-avatar', 19 * min),
    run('r11', 'PR 11: mobile parity', 'alice/paired-bots-mobile', 5 * min, {
      state: 'asking-bot'
    }),
    run('r12', 'PR 12: phone sign-in', 'alice/paired-bots-phone', 2 * min)
  ],
  finished: [
    done('r6', 'PR 6: relay auth review', 'alice/paired-bots-relay-review', 14 * min),
    done('r5', 'PR 5: connectors on server', 'alice/paired-bots-connector-setup', 55 * min)
  ],
  finishedTotal: 11
})
const linear = chat('linear', 'ENG-9312 Duplicate rows in Working on', {
  origin: 'linear',
  lastActiveAt: now - 3 * 3_600_000,
  preview: 'Found it: the worker preamble becomes the title.',
  running: [run('l1', 'Fix duplicate worker titles', 'alice/eng-9312-dup-rows', 18 * min)],
  finished: [
    done('l2', 'Repro ENG-9312 on a fresh bot', 'alice/eng-9312-repro', 9 * min, {
      state: 'failed'
    })
  ]
})
const layout = chat('layout', 'Feedback on HTML layout', {
  origin: 'slack',
  originLabel: '#design',
  lastActiveAt: now - 86_400_000,
  finished: [
    done('h1', 'Mock the layout', 'alice/layout-mock', 9 * min),
    done('h2', 'Shoot the layout', 'alice/layout-shots', 4 * min),
    done('h3', 'Review the layout', 'alice/layout-review', 6 * min)
  ]
})
const review = chat('review', 'Review #40189 dictation retry', {
  origin: 'github',
  originLabel: 'stablyai/orca#40189',
  unread: true,
  lastActiveAt: now - 5 * 3_600_000,
  preview: 'Approved with one nit on the retry backoff.',
  finished: [
    done('g1', 'Address the retry backoff nit', 'alice/dictation-retry-nit', 6 * min),
    done('g2', 'Re-run dictation tests', 'alice/dictation-retry-tests', 9 * min)
  ]
})
const digest = chat('digest', 'Morning standup digest', {
  origin: 'automation',
  originLabel: 'Morning standup digest',
  lastActiveAt: now - 2 * 86_400_000,
  preview: 'Posted the digest to #standup.'
})
const closed = [
  chat('c1', 'Try a second agent on the import flow', {
    closed: true,
    closedAt: now - 20 * min,
    lastActiveAt: now - 20 * min,
    finished: [done('c1w', 'Import flow with a second agent', 'alice/import-flow', 12 * min)]
  }),
  chat('c2', 'Is the relay down?', {
    origin: 'slack',
    originLabel: '#eng',
    closed: true,
    closedAt: now - 7 * 86_400_000,
    lastActiveAt: now - 7 * 86_400_000,
    preview: 'No, a cell restarted.'
  })
]
const newThread = chat('new-slack', 'Can bots read Slack canvases?', {
  origin: 'slack',
  originLabel: '#bots',
  unseen: true,
  unread: true,
  lastActiveAt: now - 3 * min,
  preview: 'Yes, with the canvases:read scope. Want me to add it?'
})
// A terminal-only automation run: a chat row of its own, with the automation's icon.
const triageRun = chat('run:r1', 'Triage new Orca issues', {
  origin: 'automation',
  live: 'needs-you',
  lastActiveAt: now - 6 * min,
  run: { automationId: 'a1', runId: 'r1', worktreeId: 'repo-1::/triage', paneKey: 't:1' }
})
const CHATS = [
  home,
  slack,
  triageRun,
  draft,
  newThread,
  rollout,
  linear,
  layout,
  review,
  digest,
  ...closed
]

const ACTIVITY: BotActivity = {
  workers: [],
  inProgress: [],
  completed: [],
  automations: [],
  waits: [],
  upNext: { state: { running: false, seenAt: 1 }, items: [] }
}

const click = (frame: HTMLElement, label: string): void => {
  const button = [...frame.querySelectorAll('button')].find(
    (entry) => entry.textContent?.trim() === label
  )
  button?.click()
}

export const normalDay = defineFixture({
  width: 350,
  store: chatsTab('working'),
  setup: stubBotPanel(ACTIVITY, bot, CHATS),
  render: () => <BotPanelFrame />
})

/** Home Chat unfolded: five workers, then Show more. */
export const unfolded = defineFixture({
  width: 350,
  store: chatsTab('working'),
  setup: stubBotPanel(ACTIVITY, bot, CHATS),
  render: () => <BotPanelFrame />,
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    frame.querySelector<HTMLButtonElement>('button[aria-label="Unfold Home Chat"]')?.click()
  }
})

/** The older page: the oldest chats, then the closed ones, however recent. */
export const olderChats = defineFixture({
  width: 350,
  store: chatsTab('working'),
  setup: stubBotPanel(ACTIVITY, bot, CHATS),
  render: () => <BotPanelFrame />,
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    click(frame, 'Show 4 older')
  }
})

export const searchRelay = defineFixture({
  width: 350,
  store: chatsTab('working'),
  setup: stubBotPanel(ACTIVITY, bot, CHATS),
  render: () => <BotPanelFrame />,
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    const input = frame.querySelector('input')
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, 'relay')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    await new Promise((resolve) => setTimeout(resolve, 600))
  }
})

export const narrow = defineFixture({
  width: 220,
  store: chatsTab('working'),
  setup: stubBotPanel(ACTIVITY, bot, CHATS),
  render: () => <BotPanelFrame />
})

export const newBot = defineFixture({
  width: 350,
  store: chatsTab(null),
  setup: stubBotPanel(ACTIVITY, bot, [
    chat('home', 'Home Chat', { origin: 'home', lastActiveAt: now })
  ]),
  render: () => <BotPanelFrame />
})

const RESET = now + 40 * min
// A worker and a chat stopped on their usage limit: the stopped mark, its words and Home Chat's count.
const limitHome = {
  ...home,
  running: home.running.map((worker) =>
    worker.key === 'w1' ? { ...worker, worktreeId: 'wt-phone-bots' } : worker
  )
}
const LIMIT_CHATS = CHATS.map((entry) => (entry.chatId === 'home' ? limitHome : entry))

function usageLimitFixture(auto: boolean) {
  return defineFixture({
    width: 350,
    store: chatsTab('working'),
    setup: () => {
      stubBotPanel(ACTIVITY, bot, LIMIT_CHATS)()
      stubUsageLimitFeed([
        { sessionId: 'phone-worker', workspaceId: 'wt-phone-bots', resetsAt: RESET, auto },
        {
          sessionId: 'linear',
          workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
          resetsAt: RESET,
          auto
        }
      ])
    },
    render: () => <BotPanelFrame />,
    interact: async (frame) => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      frame.querySelector<HTMLButtonElement>('button[aria-label="Unfold Home Chat"]')?.click()
    }
  })
}

export const usageLimitWaiting = usageLimitFixture(false)
export const usageLimitContinues = usageLimitFixture(true)

// Shared with two teammates: their chats name them, and the search field ends in a person filter.
const ALICE = { accountId: 'acc-alice', name: 'Alice Park' }
const sharedBot = {
  ...bot,
  shares: [
    {
      kind: 'account' as const,
      shareId: 's-alice',
      accountId: ALICE.accountId,
      name: ALICE.name,
      email: 'alice@example.com',
      addedAt: 1
    },
    {
      kind: 'account' as const,
      shareId: 's-bo',
      accountId: 'acc-bo',
      email: 'bo@example.com',
      addedAt: 1
    }
  ]
}
const SHARED_CHATS = [
  {
    ...home,
    preview: 'The plugin cleanup fix is ready to merge and needs your OK.',
    running: home.running.slice(1, 3),
    runningTotal: 2
  },
  draft,
  chat('claude', 'Claude Chat', {
    lastActiveAt: now - min,
    person: { accountId: 'acc-bo', name: 'bo@example.com' }
  }),
  chat('installer', 'Why the Windows installer still asks for admin', {
    lastActiveAt: now - 20 * min,
    person: ALICE,
    preview: 'Fixed in 1.4.231: a per-user install no longer asks for admin rights.'
  }),
  chat('crashes', 'Check the crash reports for 1.4.231', {
    origin: 'slack',
    originLabel: '#releases',
    lastActiveAt: now - 50 * min,
    person: ALICE,
    preview: 'Three new crashes since Tuesday, all in the updater on Windows 10.'
  }),
  chat('notes', 'Plan the 1.4.232 cut', {
    lastActiveAt: now - 3 * 60 * min,
    preview: 'Three fixes are queued; the updater one goes first.'
  }),
  digest
]
const openPersonFilter = async (frame: HTMLElement): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 300))
  frame
    .querySelector('button[aria-label^="Filter by person"]')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await new Promise((resolve) => setTimeout(resolve, 200))
}

const filterOpen = (agent: Parameters<typeof stubBotPanel>[1]) =>
  defineFixture({
    width: 420,
    store: chatsTab('working'),
    setup: stubBotPanel(ACTIVITY, agent, SHARED_CHATS),
    render: () => <BotPanelFrame />,
    interact: openPersonFilter
  })

export const sharedFilterOpen = filterOpen(sharedBot)

export const sharedPersonPicked = defineFixture({
  width: 420,
  store: chatsTab('working'),
  setup: stubBotPanel(ACTIVITY, sharedBot, SHARED_CHATS),
  render: () => <BotPanelFrame />,
  interact: async (frame) => {
    await openPersonFilter(frame)
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (entry) => entry.textContent?.trim() === ALICE.name
    )
    item?.click()
    await new Promise((resolve) => setTimeout(resolve, 200))
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
  }
})

// Alice's copy on her own computer: her host names the people, and she opens on her own.
const BO = { accountId: 'acc-bo', name: 'Bo' }
export const teammateFilterOpen = filterOpen({
  ...bot,
  shareViewer: { accountId: ALICE.accountId, ownerName: 'Sam', teammates: [ALICE, BO] }
})

const botHomeKey = folderWorkspaceKey(bot.folderWorkspaceId)
export const continueFromPhone = defineFixture({
  width: 350,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture seeds only the tab fields BotChatsPanel and phone-continuation read.
  store: {
    ...chatsTab('working'),
    activeGroupIdByWorktree: { [botHomeKey]: 'g1' },
    groupsByWorktree: {
      [botHomeKey]: [
        {
          id: 'g1',
          activeTabId: 'agent-chat-tab-v1-home',
          tabOrder: ['agent-chat-tab-v1-home', 'agent-chat-tab-v1-slack']
        }
      ]
    },
    unifiedTabsByWorktree: {
      [botHomeKey]: [
        {
          id: 'agent-chat-tab-v1-home',
          worktreeId: botHomeKey,
          groupId: 'g1',
          contentType: 'agent-session',
          entityId: 'home',
          title: 'Home Chat',
          isPinned: true
        },
        {
          id: 'agent-chat-tab-v1-slack',
          worktreeId: botHomeKey,
          groupId: 'g1',
          contentType: 'agent-session',
          entityId: 'slack',
          title: 'Why ux-designer didn’t reply',
          isPinned: false
        }
      ]
    }
  } as unknown as ReturnType<typeof chatsTab>,
  setup: () => {
    resetPhoneContinuationStateForTests()
    stubBotPanel(ACTIVITY, bot, CHATS)()
    const runtime = window.api.runtime
    const prev = runtime.call
    Reflect.set(window.api, 'runtime', {
      ...runtime,
      call: async (request: Parameters<typeof prev>[0]) =>
        request.method === 'session.tabs.phonePick'
          ? {
              ok: true,
              result: {
                tabId: 'agent-session:slack',
                sessionId: 'slack',
                title: 'Why ux-designer didn’t reply',
                selectedAt: now
              }
            }
          : prev(request)
    })
  },
  render: () => <BotPanelFrame />,
  interact: async () => {
    await checkPhoneContinuation(bot, botHomeKey, 'agent-chat-tab-v1-home', 'home')
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
})
