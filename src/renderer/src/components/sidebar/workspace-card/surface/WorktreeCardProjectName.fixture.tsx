import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { MINUTE, makeWorktree, seedWorkspaces } from '../../worktree-card-slot-fixture-seeds'
import WorktreeCard from './WorktreeCard'
import { WorktreeCardDisplayMenuItem } from './worktree-card-display-menu'
import { setRendererUiLanguage } from '@/i18n/i18n'
import type { UiLanguage } from '../../../../../../shared/i18n/ui-language'

const NOW = 1_796_900_000_000
const ZH_REPOS: Repo[] = [
  {
    id: 'repo-zh-1',
    path: '/p/zh1',
    displayName: '数据分析平台',
    badgeColor: '#737373',
    addedAt: 1
  },
  { id: 'repo-zh-2', path: '/p/zh2', displayName: '数据中台', badgeColor: '#737373', addedAt: 2 },
  { id: 'repo-zh-3', path: '/p/zh3', displayName: '数据看板', badgeColor: '#737373', addedAt: 3 },
  { id: 'repo-zh-4', path: '/p/zh4', displayName: '龍', badgeColor: '#737373', addedAt: 4 }
]
const EN_REPOS: Repo[] = [
  {
    id: 'repo-en-1',
    path: '/p/en1',
    displayName: 'billing-service',
    badgeColor: '#737373',
    addedAt: 1
  },
  {
    id: 'repo-en-2',
    path: '/p/en2',
    displayName: 'enterprise-billing-reconciliation-service',
    badgeColor: '#737373',
    executionHostId: 'runtime:devbox',
    addedAt: 2
  },
  {
    id: 'repo-en-3',
    path: '/p/en3',
    displayName: 'marketing-site',
    badgeColor: '#737373',
    addedAt: 3
  },
  {
    id: 'repo-en-4',
    path: '/p/en4',
    displayName: 'customer-analytics-reporting-platform',
    badgeColor: '#737373',
    addedAt: 4
  }
]

function cardListFixture({
  repos,
  width,
  dense = false,
  v2 = true,
  projectBadge = true,
  projectTint = false
}: {
  repos: Repo[]
  width: number
  dense?: boolean
  v2?: boolean
  projectBadge?: boolean
  projectTint?: boolean
}) {
  const names = [
    'fix-login-redirect',
    'add-export-button',
    'speed-up-search',
    'migrate-legacy-webhooks'
  ]
  const rows = repos.map((repo, index) => ({
    repo,
    worktree: {
      ...makeWorktree(
        { id: `${repo.id}-wt`, name: names[index], agents: [], lastActivityMinutesAgo: 4 },
        NOW
      ),
      repoId: repo.id,
      branch: `ama/${names[index]}`,
      isMainWorktree: dense && index === 0,
      comment: dense && index === 1 ? 'Needs follow-up' : '',
      linkedItems:
        dense && index === 1
          ? [
              {
                provider: 'github' as const,
                type: 'issue' as const,
                number: 128,
                url: 'https://example.com/i/128'
              },
              {
                provider: 'github' as const,
                type: 'pr' as const,
                number: 482,
                url: 'https://example.com/p/482'
              }
            ]
          : index === 0
            ? [
                {
                  provider: 'github' as const,
                  type: 'pr' as const,
                  number: 482,
                  url: 'https://example.com/p/482'
                }
              ]
            : []
    }
  }))
  return defineFixture({
    // ComponentFixtureFrame adds p-4 (32px) around the rendered sidebar slice.
    width: width + 32,
    setup: () => {
      seedWorkspaces(
        [
          {
            id: rows[0].worktree.id,
            name: rows[0].worktree.displayName,
            agents: [{ agentType: 'claude', state: 'done', minutesAgo: 4 }]
          },
          {
            id: rows[1].worktree.id,
            name: rows[1].worktree.displayName,
            agents: [
              { agentType: 'claude', state: 'working', minutesAgo: 2 },
              { agentType: 'codex', state: 'done', minutesAgo: 5 },
              { agentType: 'gemini', state: 'done', minutesAgo: 8 }
            ]
          }
        ],
        NOW
      )
      useAppStore.setState((state) => ({
        repos,
        groupBy: 'none',
        worktreesByRepo: Object.fromEntries(
          rows.map(({ repo, worktree }) => [repo.id, [worktree]])
        ),
        worktreeCardProperties: dense
          ? ['status', 'inline-agents', 'branch', 'host', 'issue', 'comment', 'ports', 'pr']
          : ['status', 'inline-agents', 'branch', 'pr'],
        agentActivityDisplayMode: 'compact',
        settings: state.settings
          ? {
              ...state.settings,
              experimentalNewWorktreeCardStyle: true,
              experimentalWorktreeCardV2: v2,
              worktreeCardProjectBadge: projectBadge,
              worktreeCardProjectName: true,
              worktreeCardProjectTint: projectTint
            }
          : null,
        workspacePortScansByKey: {
          'environment:devbox:all': {
            platform: 'unknown',
            scannedAt: NOW - MINUTE,
            ports: dense
              ? [
                  {
                    kind: 'workspace',
                    id: 'p1',
                    bindHost: '127.0.0.1',
                    connectHost: 'localhost',
                    port: 3000,
                    protocol: 'http',
                    owner: {
                      worktreeId: rows[1].worktree.id,
                      repoId: rows[1].repo.id,
                      displayName: rows[1].worktree.displayName,
                      path: rows[1].worktree.path,
                      confidence: 'cwd'
                    }
                  }
                ]
              : []
          }
        }
      }))
    },
    render: () => (
      <div className="bg-worktree-sidebar px-1 py-1.5 space-y-0.5" style={{ width }}>
        {rows.map(({ worktree, repo }, index) => (
          <WorktreeCard
            key={worktree.id}
            worktree={worktree}
            repo={repo}
            isActive={index === 1}
            isMultiSelected={projectTint && index === 2}
            flushSurface
            nativeDragEnabled={false}
            showProjectNameBadge
            hostContextLabel={dense && index === 1 ? 'devbox' : undefined}
          />
        ))}
      </div>
    )
  })
}

export const chinese260 = cardListFixture({ repos: ZH_REPOS, width: 260 })
export const chinese220 = cardListFixture({ repos: ZH_REPOS, width: 220 })
export const dense300 = cardListFixture({ repos: EN_REPOS, width: 300, dense: true })
export const dense260 = cardListFixture({ repos: EN_REPOS, width: 260, dense: true })
export const dense240 = cardListFixture({ repos: EN_REPOS, width: 240, dense: true })
export const dense220 = cardListFixture({ repos: EN_REPOS, width: 220, dense: true })
export const badgeOff260 = cardListFixture({
  repos: EN_REPOS,
  width: 260,
  dense: true,
  projectBadge: false
})
export const prFocused260 = cardListFixture({ repos: ZH_REPOS, width: 260, v2: false })
const COLORED_REPOS = EN_REPOS.map((repo, index) => ({
  ...repo,
  badgeColor: ['#8b5cf6', '#14b8a6', '#eab308', '#ec4899'][index]
}))
export const projectTintOff280 = cardListFixture({ repos: COLORED_REPOS, width: 280 })
export const projectTint280 = cardListFixture({
  repos: COLORED_REPOS,
  width: 280,
  projectTint: true
})
export const projectTintPrFocused280 = cardListFixture({
  repos: COLORED_REPOS,
  width: 280,
  projectTint: true,
  v2: false
})
export const popoverFromName = defineFixture({
  ...badgeOff260,
  width: 580,
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-worktree-card-project-name]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})

function cardDisplayMenuFixture({
  prFocused = false,
  openMore = false,
  locale = 'en'
}: {
  prFocused?: boolean
  openMore?: boolean
  locale?: UiLanguage
} = {}) {
  return defineFixture({
    width: 520,
    setup: () =>
      useAppStore.setState((state) => ({
        repos: ZH_REPOS,
        groupBy: 'none',
        worktreeCardProperties: ['status', 'inline-agents', 'host', 'pr', 'jira-issue', 'ports'],
        settings: state.settings
          ? {
              ...state.settings,
              experimentalNewWorktreeCardStyle: true,
              experimentalWorktreeCardV2: !prFocused,
              worktreeCardProjectBadge: true,
              worktreeCardProjectName: true,
              uiLanguage: locale
            }
          : null
      })),
    interact: async (frame) => {
      await setRendererUiLanguage(locale)
      await new Promise((resolve) => setTimeout(resolve, 100))
      const openSub = async (trigger: HTMLElement | null | undefined): Promise<void> => {
        trigger?.focus()
        trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      const doc = frame.ownerDocument
      await openSub(doc.querySelector<HTMLElement>('[role="menuitem"]'))
      if (openMore) {
        await openSub(
          [...doc.querySelectorAll<HTMLElement>('[role="menuitem"][aria-haspopup]')].at(-1)
        )
      }
    },
    render: () => (
      <div className="min-h-[520px]">
        <DropdownMenu defaultOpen>
          <DropdownMenuTrigger asChild>
            <button type="button" className="rounded border border-border px-2 py-1 text-xs">
              Options
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-40">
            <WorktreeCardDisplayMenuItem preserveWorkspaceBoardOpen={false} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    )
  })
}

export const cardDisplayMenu = cardDisplayMenuFixture()
export const cardDisplayMenuMore = cardDisplayMenuFixture({ openMore: true })
export const cardDisplayMenuPrFocused = cardDisplayMenuFixture({ prFocused: true })
export const cardDisplayMenuRussianPrFocusedMore = cardDisplayMenuFixture({
  prFocused: true,
  openMore: true,
  locale: 'ru'
})
export const cardDisplayMenuGermanMore = cardDisplayMenuFixture({ openMore: true, locale: 'de' })
