import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeSessionHistoryPaletteFixture } from './worktree-jump-session-history.test-fixture'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import WorktreeJumpPalette from './WorktreeJumpPalette'
import {
  makeGroup,
  makeTerminalTab,
  makeUnifiedTab,
  makeWorktree
} from './worktree-jump-palette-test-fixtures'

// Synthetic data only: section order for typed queries that pit workspace names against tab matches.
const repo: Repo = {
  id: 'repo-1',
  path: '/repos/acme-orca',
  displayName: 'acme/orca',
  badgeColor: '#22c55e',
  addedAt: 0
}

const LONG_NAME = 'feature-centralized-notification-delivery-pipeline-v2-long-name'

const workspaces = [
  ['wt-cn', 'centralized-notification', ''],
  ['wt-alpha', 'Alpha workspace', ''],
  ['wt-roadmap', 'roadmap-planning', ''],
  ['wt-billing', 'billing-cleanup', 'Draft design docs for invoices'],
  ['wt-long', LONG_NAME, '']
].map(([id, name, comment]) =>
  makeWorktree(id, name, {
    path: `/work/${name.toLowerCase().replaceAll(' ', '-')}`,
    branch: `refs/heads/demo/${name.toLowerCase().replaceAll(' ', '-')}`,
    comment
  })
)

function editorFile(id: string, worktreeId: string, root: string, relativePath: string): OpenFile {
  return {
    id,
    filePath: `${root}/${relativePath}`,
    relativePath,
    worktreeId,
    language: 'typescript',
    isDirty: false,
    mode: 'edit'
  }
}

const openFiles = [
  editorFile('file-app', 'wt-cn', '/work/centralized-notification', 'src/app.ts'),
  editorFile('file-rollout', 'wt-cn', '/work/centralized-notification', 'docs/rollout-plan.md'),
  editorFile(
    'file-long',
    'wt-long',
    `/work/${LONG_NAME}`,
    'src/notifications/delivery/pipeline/centralized-notification-delivery-coordinator.ts'
  )
]

function editorTab(id: string, worktreeId: string, fileId: string): Tab {
  return { ...makeUnifiedTab(id, worktreeId, fileId, fileId), contentType: 'editor' }
}

function chatTab(id: string, worktreeId: string, label: string): Tab {
  return {
    ...makeUnifiedTab(id, worktreeId, `chat-${id}`, label),
    contentType: 'agent-session',
    agentSessionAgent: 'claude'
  }
}

const terminals: [tabId: string, worktreeId: string, title: string][] = [
  ['term-cn', 'wt-cn', 'dev server'],
  ['term-alpha', 'wt-alpha', 'Alpha chat'],
  ['term-roadmap', 'wt-roadmap', 'roadmap'],
  ['term-design', 'wt-billing', 'Notification center design doc']
]

const tabsByWorkspace: Record<string, Tab[]> = {
  'wt-cn': [
    editorTab('tab-app', 'wt-cn', 'file-app'),
    editorTab('tab-rollout', 'wt-cn', 'file-rollout'),
    makeUnifiedTab('tab-term-cn', 'wt-cn', 'term-cn', 'dev server'),
    chatTab('tab-chat-cn', 'wt-cn', 'Review chat')
  ],
  'wt-long': [editorTab('tab-long', 'wt-long', 'file-long')]
}
for (const [tabId, worktreeId, title] of terminals) {
  if (worktreeId !== 'wt-cn') {
    tabsByWorkspace[worktreeId] = [makeUnifiedTab(`tab-${tabId}`, worktreeId, tabId, title)]
  }
}

const store: Partial<AppState> = {
  activeModal: 'worktree-palette',
  repos: [repo],
  worktreesByRepo: { 'repo-1': workspaces },
  showSleepingWorkspaces: true,
  openFiles,
  ptyIdsByTabId: Object.fromEntries(terminals.map(([tabId]) => [tabId, [`pty-${tabId}`]])),
  tabsByWorktree: Object.fromEntries(
    workspaces.map((workspace) => [
      workspace.id,
      terminals
        .filter(([, worktreeId]) => worktreeId === workspace.id)
        .map(([tabId, worktreeId, title]) => makeTerminalTab(tabId, worktreeId, title))
    ])
  ),
  unifiedTabsByWorktree: tabsByWorkspace,
  groupsByWorktree: Object.fromEntries(
    Object.entries(tabsByWorkspace).map(([worktreeId, tabs]) => [
      worktreeId,
      [
        makeGroup(
          worktreeId,
          tabs.map((tab) => tab.id)
        )
      ]
    ])
  ),
  activeGroupIdByWorktree: Object.fromEntries(
    Object.keys(tabsByWorkspace).map((worktreeId) => [worktreeId, `group-${worktreeId}`])
  )
}

function paletteCase(query: string) {
  return defineFixture({
    width: 900,
    store,
    setup: () => {
      stubBots([])
      // Expose the activated workspace so keyboard Enter can be checked from outside the page.
      useAppStore.subscribe((state) => {
        document.documentElement.dataset.fixtureActiveWorktree = state.activeWorktreeId ?? ''
      })
    },
    render: () => <WorktreeJumpPalette />,
    interact: async (frame) => {
      const doc = frame.ownerDocument
      for (let attempt = 0; attempt < 60 && !doc.querySelector('[cmdk-input]'); attempt += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve))
      }
      const input = doc.querySelector<HTMLInputElement>('[cmdk-input]')
      if (!input || !query) {
        return
      }
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, query)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      for (let frameCount = 0; frameCount < 4; frameCount += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve))
      }
    }
  })
}

export const centralized = paletteCase('centralized')
export const alpha = paletteCase('alpha')
export const designDoc = paletteCase('design doc')
export const exactTabTitle = paletteCase('roadmap')
export const fullPathPaste = paletteCase('/work/centralized-notification/src/app.ts')
export const empty = paletteCase('')

export const sessionHistorySearch = makeSessionHistoryPaletteFixture(
  paletteCase('roadmap'),
  tabsByWorkspace['wt-cn']
)

export const sessionHistoryUnresolvedHost = makeSessionHistoryPaletteFixture(
  paletteCase('roadmap'),
  tabsByWorkspace['wt-cn'],
  true
)

export const sessionHistoryPairedBrowser = makeSessionHistoryPaletteFixture(
  paletteCase('roadmap'),
  tabsByWorkspace['wt-cn'],
  true,
  true
)

const secondRepo: Repo = {
  id: 'repo-2',
  path: '/repos/acme-docs',
  displayName: 'acme/docs',
  badgeColor: '#60a5fa',
  addedAt: 0
}

function makeScaleWorktrees(count: number) {
  return Array.from({ length: count }, (_, index) =>
    makeWorktree(`scale-wt-${index}`, `workspace-${String(index + 1).padStart(2, '0')}`, {
      repoId: index % 2 === 0 ? 'repo-1' : 'repo-2',
      path: `/work/workspace-${index + 1}`,
      branch: `refs/heads/feat/item-${index + 1}`,
      lastActivityAt: 1000 - index
    })
  )
}

async function nextFrames(count: number): Promise<void> {
  for (let frame = 0; frame < count; frame += 1) {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
}

async function waitForElement<T extends Element>(find: () => T | null | undefined): Promise<T> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const element = find()
    if (element) {
      return element
    }
    await nextFrames(1)
  }
  throw new Error('Fixture element did not appear')
}

/** Jump always opens unfiltered, so chip fixtures pick their projects in the Filter menu. */
async function pickProjectFilters(frame: HTMLElement, labels: readonly string[] | 'all') {
  const doc = frame.ownerDocument
  const buttons = () => Array.from(doc.querySelectorAll<HTMLButtonElement>('button'))
  const trigger = await waitForElement(() =>
    doc.querySelector<HTMLButtonElement>('button[aria-label="Filter results"]')
  )
  trigger.click()
  if (labels === 'all') {
    const selectAll = await waitForElement(() =>
      buttons().find((button) => button.textContent?.startsWith('Select all matching'))
    )
    selectAll.click()
  } else {
    for (const label of labels) {
      const option = await waitForElement(() =>
        buttons().find(
          (button) =>
            button.getAttribute('role') === 'option' && button.textContent?.includes(label)
        )
      )
      option.click()
      await nextFrames(1)
    }
  }
  await nextFrames(1)
  doc.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await nextFrames(4)
}

function scaleCase(partialStore: Partial<AppState>, filterLabels?: readonly string[] | 'all') {
  return defineFixture({
    width: 900,
    store: {
      activeModal: 'worktree-palette',
      showSleepingWorkspaces: true,
      ...partialStore
    },
    render: () => <WorktreeJumpPalette />,
    interact: filterLabels ? (frame) => pickProjectFilters(frame, filterLabels) : undefined
  })
}

export const loading = scaleCase({
  repos: [repo, secondRepo],
  worktreesByRepo: {}
})

export const noMatches = scaleCase({
  repos: [],
  worktreesByRepo: {},
  openFiles: [],
  tabsByWorktree: {},
  unifiedTabsByWorktree: {}
})

export const emptyFilterActive = scaleCase(
  {
    repos: [repo, secondRepo],
    worktreesByRepo: {
      'repo-1': [
        makeWorktree('filter-wt-1', 'workspace-01', {
          repoId: 'repo-1',
          path: '/work/workspace-1',
          branch: 'refs/heads/feat/item-1',
          lastActivityAt: 1000
        })
      ]
    },
    openFiles: [],
    tabsByWorktree: {},
    unifiedTabsByWorktree: {}
  },
  ['acme/docs']
)

export const emptyNoOtherWorktrees = scaleCase({
  repos: [repo],
  activeWorktreeId: 'only-wt',
  worktreesByRepo: {
    'repo-1': [
      makeWorktree('only-wt', 'only-workspace', {
        repoId: 'repo-1',
        path: '/work/only-workspace',
        branch: 'refs/heads/main',
        isMainWorktree: true
      })
    ]
  },
  openFiles: [],
  tabsByWorktree: {},
  unifiedTabsByWorktree: {}
})

export const oneResult = scaleCase({
  repos: [repo, secondRepo],
  worktreesByRepo: { 'repo-1': makeScaleWorktrees(1) }
})

export const typical = scaleCase({
  repos: [repo, secondRepo],
  worktreesByRepo: {
    'repo-1': makeScaleWorktrees(8).filter((w) => w.repoId === 'repo-1'),
    'repo-2': makeScaleWorktrees(8).filter((w) => w.repoId === 'repo-2')
  }
})

export const many = scaleCase({
  repos: [repo, secondRepo],
  worktreesByRepo: {
    'repo-1': makeScaleWorktrees(24).filter((w) => w.repoId === 'repo-1'),
    'repo-2': makeScaleWorktrees(24).filter((w) => w.repoId === 'repo-2')
  }
})

const filterRepos: Repo[] = Array.from({ length: 12 }, (_, index) => ({
  id: `filter-repo-${index + 1}`,
  path: `/repos/acme-project-${String(index + 1).padStart(2, '0')}`,
  displayName: `acme/project-${String(index + 1).padStart(2, '0')}`,
  badgeColor: index % 2 === 0 ? '#22c55e' : '#60a5fa',
  addedAt: 0
}))

const filterWorktreesByRepo = Object.fromEntries(
  filterRepos.map((filterRepo, index) => [
    filterRepo.id,
    [
      makeWorktree(`flt-wt-${index + 1}`, `workspace-${String(index + 1).padStart(2, '0')}`, {
        repoId: filterRepo.id,
        path: `/work/workspace-${String(index + 1).padStart(2, '0')}`,
        branch: `refs/heads/feat/item-${index + 1}`,
        lastActivityAt: 1000 - index
      })
    ]
  ])
)

const filterStore = { repos: filterRepos, worktreesByRepo: filterWorktreesByRepo }

export const filterNone = scaleCase(filterStore)

export const filterOne = scaleCase(filterStore, ['acme/project-01'])

export const filterThree = scaleCase(filterStore, [
  'acme/project-01',
  'acme/project-02',
  'acme/project-03'
])

export const filterMany = scaleCase(filterStore, 'all')

export const taskSelected = defineFixture({
  width: 900,
  store: {
    activeModal: 'worktree-palette',
    repos: [repo, secondRepo],
    worktreesByRepo: {},
    openFiles: [],
    tabsByWorktree: {},
    unifiedTabsByWorktree: {}
  },
  setup: () => {
    const linear: unknown = window.api.linear
    Reflect.set(window.api, 'linear', {
      ...(typeof linear === 'object' && linear ? linear : {}),
      status: async () => ({
        connected: true,
        selectedWorkspaceId: 'ws-acme',
        activeWorkspaceId: 'ws-acme'
      }),
      searchIssues: async () => [
        {
          id: 'issue-acme-42',
          identifier: 'ACME-42',
          title: 'Align palette footer hints and clear rail',
          url: 'https://linear.example/acme/issue/ACME-42',
          workspaceId: 'ws-acme',
          workspaceName: 'Acme',
          state: { name: 'In Progress', color: '#f59e0b', type: 'started' },
          team: { id: 'team-acme', key: 'ACME', name: 'Acme' },
          assignee: null,
          labels: []
        }
      ]
    })
  },
  render: () => <WorktreeJumpPalette />,
  interact: async (frame) => {
    const doc = frame.ownerDocument
    for (let attempt = 0; attempt < 60 && !doc.querySelector('[cmdk-input]'); attempt += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    const input = doc.querySelector<HTMLInputElement>('[cmdk-input]')
    if (!input) {
      return
    }
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      'ACME-42'
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
    // Wait for the 600ms task-search debounce and result render.
    for (
      let attempt = 0;
      attempt < 60 && !doc.querySelector('[data-slot="palette-footer-create-hint"]');
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
  }
})
