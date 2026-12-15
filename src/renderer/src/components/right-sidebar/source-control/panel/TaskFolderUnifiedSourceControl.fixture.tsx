import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import type { TaskFolderSourceControlRoute } from '@/runtime/source-control/git/runtime-task-folder-client'
import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { TaskFolderUnifiedSourceControl } from './TaskFolderUnifiedSourceControl'
import type { TaskFolderActionFailure } from './task-folder-action-failure'
import {
  actionFailure,
  commitFailure,
  RECOVERY_AI,
  REJECTED_PUSH_OUTPUT,
  TASK_ROOT
} from './task-folder-failure-fixture-data'
import { taskFolderReviewSession } from './task-folder-review-session'

const FRAME_PADDING_PX = 32
const NARROW_PANEL_WIDTH = 200
const WIDE_PANEL_WIDTH = 360

const ROUTE: TaskFolderSourceControlRoute = {
  target: { kind: 'local' },
  worktreeId: 'task-folder-fixture',
  hostId: null
}

function makeSnapshot(options?: {
  repoNames?: readonly string[]
  dirtyCount?: number
  staged?: boolean
}): MultiRepoWorkspaceStatusSnapshot {
  const names = options?.repoNames ?? ['acme-app', 'acme-api']
  const dirtyCount = options?.dirtyCount ?? 0
  const staged = options?.staged ?? false
  const repositories = names.map((name, index) => {
    const isDirty = index < dirtyCount
    return {
      rootPath: `/home/dev/workspaces/demo-task/${name}`,
      relativePath: name,
      displayName: name,
      statusToken: 'fixture-revision',
      branch: 'feat/demo-sync',
      upstream: null,
      ahead: 0,
      behind: 0,
      changes: isDirty
        ? [
            {
              path: 'src/index.ts',
              indexStatus: staged ? 'M' : ' ',
              worktreeStatus: staged ? ' ' : 'M',
              staged,
              unstaged: !staged,
              untracked: false
            }
          ]
        : []
    }
  })
  return {
    workspaceRoot: '/home/dev/workspaces/demo-task',
    repositories,
    totalChangedFiles: dirtyCount,
    scannedAt: 1
  }
}

async function waitForReposLoaded(frame: HTMLElement, repoName: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (frame.textContent?.includes(repoName)) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for multi-repo status fixture to load')
}

type Locale = 'en' | 'de' | 'es' | 'fr' | 'ja' | 'ko' | 'pt' | 'ru' | 'tr' | 'zh' | 'zh-Hant'

function buildFixture(options: {
  panelWidth: number
  locale?: Locale
  snapshot?: MultiRepoWorkspaceStatusSnapshot
  openDropdown?: boolean
  selectRepoName?: string
  excludeFirstRepo?: boolean
  actionFailure?: TaskFolderActionFailure
  openDetails?: boolean
}) {
  const {
    panelWidth,
    locale = 'en',
    snapshot = makeSnapshot(),
    openDropdown = false,
    selectRepoName,
    excludeFirstRepo = false,
    actionFailure = null,
    openDetails = false
  } = options
  const session = taskFolderReviewSession(ROUTE, TASK_ROOT)
  const visibleMembers: readonly TaskFolderMemberCheckout[] = snapshot.repositories.map((repo) => ({
    memberId: repo.displayName,
    displayName: repo.displayName,
    kind: 'git',
    sourcePath: `/home/dev/src/${repo.displayName}`,
    checkoutPath: repo.rootPath,
    relativePath: repo.relativePath
  }))

  return defineFixture({
    width: panelWidth + FRAME_PADDING_PX,
    store: {
      fetchHostedReviewForBranch: async () => null
    },
    setup: () => {
      const originalProjects = window.api.projects
      const previousLanguage = i18n.language
      const previousUiLanguage = useAppStore.getState().settings?.uiLanguage
      Reflect.set(window.api, 'projects', {
        ...originalProjects,
        getMultiRepoStatus: async () => snapshot
      })
      session.setState({ scope: 'all', actionFailures: actionFailure ? [actionFailure] : [] })
      return () => {
        session.setState({ actionFailures: [] })
        Reflect.set(window.api, 'projects', originalProjects)
        useAppStore.setState((state) => ({
          settings:
            state.settings &&
            (previousUiLanguage === undefined
              ? state.settings
              : { ...state.settings, uiLanguage: previousUiLanguage })
        }))
        void i18n.changeLanguage(previousLanguage)
      }
    },
    render: () => (
      <div
        className="overflow-hidden border border-border bg-background"
        style={{ width: panelWidth }}
      >
        <TaskFolderUnifiedSourceControl
          route={ROUTE}
          taskFolderRoot={TASK_ROOT}
          members={visibleMembers}
          anchorCheckoutPath=""
          anchorContent={null}
          recoveryAi={RECOVERY_AI}
        />
      </div>
    ),
    interact: async (frame) => {
      const resolved = await loadRendererUiLanguage(locale)
      useAppStore.setState((state) => ({
        settings: state.settings && { ...state.settings, uiLanguage: locale }
      }))
      await i18n.changeLanguage(resolved)
      await waitForReposLoaded(frame, snapshot.repositories[0]?.displayName ?? 'acme-app')

      if (selectRepoName) {
        const trigger = frame.querySelector<HTMLButtonElement>(
          '[data-slot="dropdown-menu-trigger"]'
        )
        trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        await new Promise((resolve) => setTimeout(resolve, 40))
        const item = Array.from(
          document.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-item"]')
        ).find((entry) => entry.textContent?.includes(selectRepoName))
        item?.click()
        await new Promise((resolve) => setTimeout(resolve, 40))
      }

      if (excludeFirstRepo) {
        const checkbox = frame.querySelector<HTMLButtonElement>('[role="checkbox"]')
        checkbox?.click()
        await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
      }

      const headerRow = frame.querySelector<HTMLElement>('[data-slot="dropdown-menu-trigger"]')
        ?.parentElement?.parentElement
      const input = frame.querySelector<HTMLElement>('input[data-slot="input"]')
      const actionRow = frame.querySelector<HTMLElement>('input[data-slot="input"] + div')
      const buttons = actionRow ? Array.from(actionRow.querySelectorAll('button')) : []
      if (!headerRow || !input || !actionRow || buttons.length !== 2) {
        throw new Error('Expected header, commit input, and two action buttons')
      }

      const headerRect = headerRow.getBoundingClientRect()
      const inputRect = input.getBoundingClientRect()
      const rowRect = actionRow.getBoundingClientRect()
      const triggerRect = headerRow
        .querySelector<HTMLElement>('[data-slot="dropdown-menu-trigger"]')
        ?.getBoundingClientRect()
      const refreshButton = headerRow.querySelector<HTMLElement>('button[aria-label]')
      const refreshRect = refreshButton?.getBoundingClientRect()

      if (
        !triggerRect ||
        !refreshRect ||
        Math.abs(triggerRect.left - inputRect.left) > 1.5 ||
        Math.abs(rowRect.left - inputRect.left) > 1.5 ||
        Math.abs(refreshRect.right - inputRect.right) > 1.5 ||
        Math.abs(rowRect.right - inputRect.right) > 1.5
      ) {
        throw new Error('Header, input, and action buttons must share 12px left/right edges')
      }

      if (headerRow.scrollWidth > headerRow.clientWidth + 1 || headerRect.height > 40) {
        throw new Error('Header must stay one line without horizontal overflow')
      }

      const [commitRect, pushRect] = buttons.map((button) => button.getBoundingClientRect())
      if (Math.abs(commitRect.top - pushRect.top) > 1.5) {
        throw new Error('Commit and Push buttons must stay on one row')
      }
      if (Math.abs(commitRect.width - pushRect.width) > 1.5) {
        throw new Error('Commit and Push buttons must have equal width')
      }
      if (commitRect.right > pushRect.left + 0.5) {
        throw new Error('Commit and Push buttons overlap horizontally')
      }
      for (const button of buttons) {
        const rect = button.getBoundingClientRect()
        if (rect.left < rowRect.left - 0.5 || rect.right > rowRect.right + 0.5) {
          throw new Error('Action button overflows the commit row horizontally')
        }
        if (button.scrollWidth > button.clientWidth + 1 || rect.height > 28) {
          throw new Error('Action button overflows or wraps inside its bounds')
        }
      }

      if (!selectRepoName) {
        const menuLabel = headerRow.querySelector<HTMLElement>(
          '[data-slot="dropdown-menu-trigger"] > span'
        )
        const buttonLabels = buttons.map((button) => button.querySelector<HTMLElement>('span'))
        const clipped = [
          { name: 'menu', el: menuLabel },
          { name: 'commit', el: buttonLabels[0] },
          { name: 'push', el: buttonLabels[1] }
        ]
          .filter(({ el }) => el && el.scrollWidth > el.clientWidth + 1)
          .map(
            ({ name, el }) =>
              `${name}("${el?.textContent ?? ''}" ${el?.scrollWidth}/${el?.clientWidth})`
          )
        if (clipped.length > 0) {
          throw new Error(`Locale ${locale} clipped at ${panelWidth}px: ${clipped.join(', ')}`)
        }
      }

      if (actionFailure) {
        const notice = frame.querySelector<HTMLElement>(
          `#task-folder-${actionFailure.action}-error`
        )
        if (!notice) {
          throw new Error(`Expected the inline ${actionFailure.action} recovery notice`)
        }
        if (notice.getBoundingClientRect().height > 140) {
          throw new Error('Recovery notice must stay compact')
        }
      }

      if (openDetails) {
        const details = Array.from(frame.querySelectorAll<HTMLButtonElement>('button')).find(
          (button) => button.textContent === 'Details'
        )
        details?.click()
        await new Promise((resolve) => setTimeout(resolve, 120))
        if (!document.querySelector('[role="dialog"] pre')) {
          throw new Error('Expected the failure details dialog')
        }
      }

      if (openDropdown) {
        const trigger = frame.querySelector<HTMLButtonElement>(
          '[data-slot="dropdown-menu-trigger"]'
        )
        trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        await new Promise((resolve) => setTimeout(resolve, 60))
      }
    }
  })
}

export const narrowBatchEn = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  snapshot: makeSnapshot({ dirtyCount: 0 })
})

export const wideBatchEn = buildFixture({
  panelWidth: WIDE_PANEL_WIDTH,
  snapshot: makeSnapshot({ dirtyCount: 1 })
})

export const narrowDropdownOpenEn = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  snapshot: makeSnapshot({
    repoNames: ['acme-app', 'acme-billing-reconciliation-service'],
    dirtyCount: 1
  }),
  openDropdown: true
})

export const narrowFocusedLongRepoEn = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  snapshot: makeSnapshot({
    repoNames: ['acme-app', 'acme-billing-reconciliation-service'],
    dirtyCount: 2
  }),
  selectRepoName: 'acme-billing-reconciliation-service'
})

export const narrowExcludedEn = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  snapshot: makeSnapshot({ dirtyCount: 1 }),
  excludeFirstRepo: true
})

export const narrowBatchDe = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  locale: 'de',
  snapshot: makeSnapshot({ dirtyCount: 2 })
})

export const narrowBatchRu = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  locale: 'ru',
  snapshot: makeSnapshot({ dirtyCount: 2 })
})

export const narrowBatchJa = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  locale: 'ja',
  snapshot: makeSnapshot({ dirtyCount: 2 })
})

export const narrowBatchFr = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  locale: 'fr',
  snapshot: makeSnapshot({ dirtyCount: 2 })
})

export const narrowBatchEs = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  locale: 'es',
  snapshot: makeSnapshot({ dirtyCount: 2 })
})

export const narrowBatchZh = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  locale: 'zh',
  snapshot: makeSnapshot({ dirtyCount: 2 })
})

export const narrowBatchKo = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  locale: 'ko',
  snapshot: makeSnapshot({ dirtyCount: 2 })
})

export const narrowBatchPt = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  locale: 'pt',
  snapshot: makeSnapshot({ dirtyCount: 2 })
})

export const narrowBatchTr = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  locale: 'tr',
  snapshot: makeSnapshot({ dirtyCount: 2 })
})

export const narrowBatchZhHant = buildFixture({
  panelWidth: NARROW_PANEL_WIDTH,
  locale: 'zh-Hant',
  snapshot: makeSnapshot({ dirtyCount: 2 })
})

export const commitFailedOneRepoEn = buildFixture({
  panelWidth: WIDE_PANEL_WIDTH,
  snapshot: makeSnapshot({ dirtyCount: 2 }),
  actionFailure: commitFailure(['acme-app'])
})

export const commitFailedTwoReposEn = buildFixture({
  panelWidth: WIDE_PANEL_WIDTH,
  snapshot: makeSnapshot({ dirtyCount: 2 }),
  actionFailure: commitFailure(['acme-app', 'acme-api'])
})

export const commitFailedDetailsOpenEn = buildFixture({
  panelWidth: WIDE_PANEL_WIDTH,
  snapshot: makeSnapshot({ dirtyCount: 2 }),
  actionFailure: commitFailure(['acme-app', 'acme-api']),
  openDetails: true
})

export const pushFailedOneRepoEn = buildFixture({
  panelWidth: WIDE_PANEL_WIDTH,
  snapshot: makeSnapshot({ dirtyCount: 0 }),
  actionFailure: actionFailure('push', ['acme-app'], [REJECTED_PUSH_OUTPUT])
})
