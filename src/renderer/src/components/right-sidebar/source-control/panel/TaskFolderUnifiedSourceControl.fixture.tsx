import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { RIGHT_SIDEBAR_MIN_WIDTH } from '../../layout/right-sidebar-width'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import type { TaskFolderSourceControlRoute } from '@/runtime/source-control/git/runtime-task-folder-client'
import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { TaskFolderUnifiedSourceControl } from './TaskFolderUnifiedSourceControl'

const FRAME_PADDING_PX = 32
const WIDE_SIDEBAR_WIDTH = 360

const ROUTE: TaskFolderSourceControlRoute = {
  target: { kind: 'local' },
  worktreeId: 'task-folder-fixture',
  hostId: null
}

const MEMBERS: readonly TaskFolderMemberCheckout[] = [
  {
    memberId: 'acme-app',
    displayName: 'acme-app',
    kind: 'git',
    sourcePath: '/home/dev/src/acme-app',
    checkoutPath: '/home/dev/workspaces/demo-task/acme-app',
    relativePath: 'acme-app'
  },
  {
    memberId: 'acme-api',
    displayName: 'acme-api',
    kind: 'git',
    sourcePath: '/home/dev/src/acme-api',
    checkoutPath: '/home/dev/workspaces/demo-task/acme-api',
    relativePath: 'acme-api'
  }
]

function makeSnapshot(options?: {
  repoCount?: number
  dirtyCount?: number
  staged?: boolean
}): MultiRepoWorkspaceStatusSnapshot {
  const repoCount = options?.repoCount ?? 2
  const dirtyCount = options?.dirtyCount ?? 0
  const staged = options?.staged ?? false
  const names = ['acme-app', 'acme-api']
  const repositories = Array.from({ length: repoCount }, (_, index) => {
    const name = names[index] ?? `acme-service-${index + 1}`
    const isDirty = index < dirtyCount
    return {
      rootPath: `/home/dev/workspaces/demo-task/${name}`,
      relativePath: name,
      displayName: name,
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

async function waitForReposLoaded(frame: HTMLElement): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (frame.textContent?.includes('acme-app')) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('Timed out waiting for multi-repo status fixture to load')
}

type Locale = 'en' | 'de' | 'ja' | 'fr' | 'es' | 'zh' | 'ru'

function buildFixture(options: {
  panelWidth: number
  locale?: Locale
  snapshot?: MultiRepoWorkspaceStatusSnapshot
  focusSecondRepo?: boolean
}) {
  const { panelWidth, locale = 'en', snapshot = makeSnapshot(), focusSecondRepo = false } = options
  const visibleMembers =
    snapshot.repositories.length <= 2
      ? MEMBERS
      : snapshot.repositories.map((repo) => ({
          memberId: repo.displayName,
          displayName: repo.displayName,
          kind: 'git' as const,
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
      return () => {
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
        className={
          snapshot.repositories.length > 4
            ? 'max-h-[340px] overflow-y-auto scrollbar-sleek border border-border bg-background'
            : 'overflow-hidden border border-border bg-background'
        }
        style={{ width: panelWidth }}
      >
        <TaskFolderUnifiedSourceControl
          route={ROUTE}
          taskFolderRoot="/home/dev/workspaces/demo-task"
          members={visibleMembers}
          anchorCheckoutPath=""
          anchorContent={null}
        />
      </div>
    ),
    interact: async (frame) => {
      const resolved = await loadRendererUiLanguage(locale)
      useAppStore.setState((state) => ({
        settings: state.settings && { ...state.settings, uiLanguage: locale }
      }))
      await i18n.changeLanguage(resolved)
      await waitForReposLoaded(frame)
      if (focusSecondRepo) {
        const repoButton = Array.from(frame.querySelectorAll('button')).find((button) =>
          button.textContent?.includes('acme-api')
        )
        repoButton?.click()
        await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
      }
      const actionRow = frame.querySelector<HTMLElement>('input + div')
      const buttons = actionRow ? Array.from(actionRow.querySelectorAll('button')) : []
      if (!actionRow || buttons.length !== 2) {
        throw new Error('Expected two commit/push action buttons')
      }
      if (snapshot.repositories.length > 4) {
        actionRow.parentElement?.scrollIntoView({ block: 'start' })
        await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
      }
      const rowRect = actionRow.getBoundingClientRect()
      const [commitRect, pushRect] = buttons.map((button) => button.getBoundingClientRect())
      for (const button of buttons) {
        const rect = button.getBoundingClientRect()
        if (rect.left < rowRect.left - 0.5 || rect.right > rowRect.right + 0.5) {
          throw new Error('Action button overflows the commit row horizontally')
        }
        if (button.scrollWidth > button.clientWidth + 1) {
          throw new Error('Action button label is clipped horizontally')
        }
      }
      const sameRow = Math.abs(commitRect.top - pushRect.top) < 2
      if (sameRow) {
        if (commitRect.right > pushRect.left + 0.5) {
          throw new Error('Action buttons overlap horizontally')
        }
        if (Math.abs(pushRect.right - rowRect.right) > 1.5) {
          throw new Error('Single-row action buttons are not right-aligned')
        }
      } else {
        if (commitRect.bottom > pushRect.top + 0.5) {
          throw new Error('Wrapped action buttons overlap vertically')
        }
        if (
          Math.abs(commitRect.right - rowRect.right) > 1.5 ||
          Math.abs(pushRect.right - rowRect.right) > 1.5
        ) {
          throw new Error('Wrapped action buttons are not right-aligned')
        }
      }
    }
  })
}

export const narrowBatchEn = buildFixture({
  panelWidth: RIGHT_SIDEBAR_MIN_WIDTH,
  snapshot: makeSnapshot({ repoCount: 2, dirtyCount: 0 })
})

export const wideBatchEn = buildFixture({
  panelWidth: WIDE_SIDEBAR_WIDTH,
  snapshot: makeSnapshot({ repoCount: 2, dirtyCount: 1 })
})

export const narrowFocusedEn = buildFixture({
  panelWidth: RIGHT_SIDEBAR_MIN_WIDTH,
  snapshot: makeSnapshot({ repoCount: 2, dirtyCount: 2 }),
  focusSecondRepo: true
})

export const narrowStagedEn = buildFixture({
  panelWidth: RIGHT_SIDEBAR_MIN_WIDTH,
  snapshot: makeSnapshot({ repoCount: 2, dirtyCount: 2, staged: true })
})

export const narrowLargeCountsEn = buildFixture({
  panelWidth: RIGHT_SIDEBAR_MIN_WIDTH,
  snapshot: makeSnapshot({ repoCount: 128, dirtyCount: 128 })
})

export const narrowBatchDe = buildFixture({
  panelWidth: RIGHT_SIDEBAR_MIN_WIDTH,
  locale: 'de',
  snapshot: makeSnapshot({ repoCount: 2, dirtyCount: 2 })
})

export const narrowBatchJa = buildFixture({
  panelWidth: RIGHT_SIDEBAR_MIN_WIDTH,
  locale: 'ja',
  snapshot: makeSnapshot({ repoCount: 2, dirtyCount: 2 })
})

export const narrowBatchFr = buildFixture({
  panelWidth: RIGHT_SIDEBAR_MIN_WIDTH,
  locale: 'fr',
  snapshot: makeSnapshot({ repoCount: 2, dirtyCount: 2 })
})

export const narrowBatchEs = buildFixture({
  panelWidth: RIGHT_SIDEBAR_MIN_WIDTH,
  locale: 'es',
  snapshot: makeSnapshot({ repoCount: 2, dirtyCount: 2 })
})

export const narrowBatchZh = buildFixture({
  panelWidth: RIGHT_SIDEBAR_MIN_WIDTH,
  locale: 'zh',
  snapshot: makeSnapshot({ repoCount: 2, dirtyCount: 2 })
})

export const narrowBatchRu = buildFixture({
  panelWidth: RIGHT_SIDEBAR_MIN_WIDTH,
  locale: 'ru',
  snapshot: makeSnapshot({ repoCount: 2, dirtyCount: 2 })
})
