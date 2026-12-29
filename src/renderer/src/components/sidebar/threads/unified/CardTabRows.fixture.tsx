import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { folderWorkspaceRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { THREAD_HOME_REQUEST } from '#shared/folder-workspaces/thread-home'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { defineFixture } from '@/component-fixtures/component-fixture'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from '../../worktree-card-slot-fixture-seeds'
import WorktreeCard from '../../workspace-card/surface/WorktreeCard'
import type { SidebarThread } from '../thread-record'
import { NO_UNIFIED_THREADS, useUnifiedThreads } from './unified-threads-store'

const now = Date.now()
const MINUTE = 60_000
type Kind = 'terminal' | 'browser' | 'editor' | 'agent-session'

const cards: { id: string; name?: string; kinds: Kind[]; unread?: boolean }[] = [
  { id: 'folder:terminal', kinds: ['terminal'] },
  { id: 'folder:browser', kinds: ['browser'] },
  { id: 'folder:file', kinds: ['editor'], unread: true },
  { id: 'folder:mixed', kinds: ['terminal', 'browser', 'editor'] },
  { id: 'folder:named', name: 'Release notes', kinds: ['terminal', 'browser'] },
  { id: 'folder:chat', kinds: ['agent-session', 'browser'] }
]
const projectSeeds: WorkspaceSeed[] = [
  {
    id: 'tab-rows-agent',
    name: 'Fix checkout totals',
    agents: [{ agentType: 'claude', state: 'done', minutesAgo: 6, message: 'Fixed the rounding' }]
  },
  { id: 'tab-rows-quiet', name: 'Update the docs', agents: [], lastActivityMinutesAgo: 55 }
]
const LABELS: Record<Kind, string> = {
  terminal: 'Terminal 1',
  browser: 'Example Domain',
  editor: 'untitled-1.md',
  'agent-session': 'New Chat'
}
const worktrees = cards.map(({ id, name = 'New thread', unread }): Worktree => ({
  ...makeWorktree({ id, name, agents: [], manualUnread: unread }, now),
  repoId: folderWorkspaceRepoId(THREAD_HOME_REQUEST),
  branch: ''
}))
const tab = (worktreeId: string, contentType: Kind, index: number): Tab => ({
  id: `${worktreeId}-${contentType}`,
  entityId: `${worktreeId}-${contentType}-entity`,
  groupId: `${worktreeId}-group`,
  worktreeId,
  contentType,
  label: LABELS[contentType],
  customLabel: null,
  color: null,
  sortOrder: index,
  createdAt: now - (index + 1) * 7 * MINUTE
})
const tabs = Object.fromEntries(
  cards.map(({ id, kinds }) => [id, kinds.map((k, i) => tab(id, k, i))])
)
const ofKind = (kind: Kind) =>
  Object.values(tabs)
    .flat()
    .filter(({ contentType }) => contentType === kind)

const terminalTab = (row: Tab): TerminalTab => ({
  id: row.entityId,
  ptyId: `pty-${row.entityId}`,
  worktreeId: row.worktreeId,
  title: row.label,
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: row.createdAt
})
const plainTerminal = (worktree: Worktree): SidebarThread => {
  const terminal = terminalTab(tabs[worktree.id][0])
  return {
    tab: terminal,
    paneKey: `shell-${terminal.id}`,
    plainTerminal: true,
    worktree,
    repo: null,
    agentType: 'unknown',
    paneTitle: terminal.title,
    currentAgentState: null,
    currentAgentEntry: null,
    latestTimestamp: terminal.createdAt,
    latestEvent: null,
    events: [],
    responsePreview: '',
    unread: false
  }
}

function threads(
  style: 'minimal' | 'pr' | 'classic',
  active = 'folder:mixed',
  full = false,
  focusClose = false
) {
  return defineFixture({
    width: 280,
    setup: () => {
      seedWorkspaces(projectSeeds, now)
      useUnifiedThreads.setState({
        ...NO_UNIFIED_THREADS,
        actions: {
          open: () => {},
          archive: () => {},
          restore: () => {},
          remove: () => {},
          snooze: async () => true,
          wake: () => {}
        },
        terminalsByWorkspace: new Map(
          worktrees
            .filter(({ id }) => tabs[id].some(({ contentType }) => contentType === 'terminal'))
            .map((worktree) => [getWorktreeHostIdentity(worktree), [plainTerminal(worktree)]])
        )
      })
      const seeded = useAppStore.getState()
      useAppStore.setState({
        settings: {
          ...getDefaultSettings('/home/test'),
          experimentalUnifiedSidebar: true,
          unifiedSidebarView: { plainTerminals: true },
          experimentalNewWorktreeCardStyle: style !== 'classic',
          experimentalWorktreeCardV2: style === 'minimal'
        },
        agentActivityDisplayMode: full ? 'full' : 'compact',
        unifiedTabsByWorktree: { ...seeded.unifiedTabsByWorktree, ...tabs },
        groupsByWorktree: Object.fromEntries(
          Object.entries(tabs).map(([worktreeId, rows]) => [
            worktreeId,
            [
              {
                id: `${worktreeId}-group`,
                worktreeId,
                activeTabId: rows[1]?.id ?? rows[0].id,
                tabOrder: rows.map(({ id }) => id)
              }
            ]
          ])
        ),
        activeGroupIdByWorktree: Object.fromEntries(
          Object.keys(tabs).map((id) => [id, `${id}-group`])
        ),
        activeView: 'terminal',
        activeWorktreeId: active,
        activeWorkspaceKey: null,
        tabsByWorktree: {
          ...seeded.tabsByWorktree,
          ...Object.fromEntries(
            ofKind('terminal').map((row) => [row.worktreeId, [terminalTab(row)]])
          )
        },
        ptyIdsByTabId: {
          ...seeded.ptyIdsByTabId,
          ...Object.fromEntries(
            ofKind('terminal').map(({ entityId }) => [entityId, [`pty-${entityId}`]])
          )
        },
        browserTabsByWorktree: Object.fromEntries(
          ofKind('browser').map((row): [string, BrowserWorkspace[]] => [
            row.worktreeId,
            [
              {
                id: row.entityId,
                worktreeId: row.worktreeId,
                url: 'https://example.com/',
                title: row.label,
                loading: false,
                faviconUrl: null,
                canGoBack: false,
                canGoForward: false,
                loadError: null,
                createdAt: row.createdAt
              }
            ]
          ])
        ),
        openFiles: ofKind('editor').map((row): OpenFile => ({
          id: row.entityId,
          filePath: `/threads/${row.label}`,
          relativePath: row.label,
          worktreeId: row.worktreeId,
          language: 'markdown',
          isDirty: false,
          mode: 'edit'
        }))
      })
    },
    interact: focusClose
      ? (frame) => frame.querySelector<HTMLButtonElement>('button[aria-label="Close tab"]')?.focus()
      : undefined,
    render: () => (
      <div className="flex flex-col gap-[5px] bg-worktree-sidebar py-2 pl-1 pr-2 text-worktree-sidebar-foreground">
        {worktrees.map((worktree) => (
          <WorktreeCard
            key={worktree.id}
            worktree={worktree}
            repo={undefined}
            isActive={worktree.id === active}
            flushSurface
            nativeDragEnabled={false}
          />
        ))}
        <div className="px-2.5 pt-4 pb-1 text-[13px] font-semibold">orca</div>
        {projectSeeds.map((seed) => (
          <WorktreeCard
            key={seed.id}
            worktree={makeWorktree(seed, now)}
            repo={FIXTURE_REPO}
            hideRepoBadge
            isActive={false}
            flushSurface
            nativeDragEnabled={false}
          />
        ))}
      </div>
    )
  })
}

export const minimal = threads('minimal')
export const minimalActive = threads('minimal', 'folder:terminal')
export const prFocused = threads('pr')
export const classicFull = threads('classic', 'folder:browser', true)
export const minimalClose = threads('minimal', 'folder:mixed', false, true)
