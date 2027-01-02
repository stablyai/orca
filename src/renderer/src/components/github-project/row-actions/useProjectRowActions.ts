import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { useRepoSlugIndex } from '@/lib/workspace/catalog/repo-slug-index'
import { launchWorkItemDirect } from '@/lib/workspace/creation/work-item/launch-work-item-direct'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { buildTaskSourceContextFromRepo } from '#shared/work-items/task-source-context'
import { githubProjectHost } from '#shared/github/projects/project-identity'
import type { GitHubProjectRow, GitHubProjectTable } from '#shared/github/projects/project-types'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitHubItemDialogProjectOrigin } from '../../github-item-dialog/load-item-details/github-item-dialog-types'
import {
  resolveMissingRepoProjectDialogState,
  resolveRepoBackedProjectDialogState
} from './project-dialog-state'
import { resolveSelectedProjectRowRepo } from '../view/project-row-filtering'
import { buildProjectWorkItem } from '@/lib/work-items/github/project-work-item'
import { useProjectRowMutations } from './useProjectRowMutations'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  nextGitHubItemOpenAct,
  type GitHubItemOpenAct
} from '@/lib/work-items/github/github-item-open-act'

type DialogRepoItem = {
  workItem: GitHubWorkItem
  repoPath: string
  repoId: string
  viewId: string | null
  origin: GitHubItemDialogProjectOrigin
  /** The row click that opened it; its read may start a stopped WSL distro. */
  openAct: GitHubItemOpenAct
}

export function useProjectRowActions({
  table,
  viewId,
  currentCacheKey,
  selectedRepoIds
}: {
  table: GitHubProjectTable | null
  viewId: string | null
  currentCacheKey: string | null
  selectedRepoIds: ReadonlySet<string>
}) {
  const repos = useAppStoreKey('repos')
  const rowMutations = useProjectRowMutations(currentCacheKey)
  const { lookupSlug, lookupSlugMatches, ready: slugIndexReady } = useRepoSlugIndex()
  const [dialogRepoItem, setDialogRepoItem] = useState<DialogRepoItem | null>(null)
  const [slugDialog, setSlugDialog] = useState<{ origin: GitHubItemDialogProjectOrigin } | null>(
    null
  )
  const [openDraftId, setOpenDraftId] = useState<string | null>(null)
  const [repoNotInOrca, setRepoNotInOrca] = useState<{
    owner: string
    repo: string
    host?: string
    url: string | null
  } | null>(null)
  // Read the live row, so a draft that is removed or becomes an issue closes.
  const openDraft =
    table?.rows.find((row) => row.id === openDraftId && row.itemType === 'DRAFT_ISSUE') ?? null
  if (openDraftId !== null && openDraft === null) {
    setOpenDraftId(null)
  }
  const activeDialogRepoItem =
    dialogRepoItem && dialogRepoItem.viewId !== viewId ? null : dialogRepoItem
  const { dialog: resolvedDialogRepoItem, repo: dialogRepo } = resolveRepoBackedProjectDialogState(
    activeDialogRepoItem,
    repos,
    selectedRepoIds
  )
  if (resolvedDialogRepoItem !== dialogRepoItem) {
    setDialogRepoItem(resolvedDialogRepoItem)
  }
  const dialogSourceContext = dialogRepo
    ? buildTaskSourceContextFromRepo({
        provider: 'github',
        projectId: dialogRepo.id,
        repo: dialogRepo
      })
    : null
  const missingDialogs = resolveMissingRepoProjectDialogState({
    slugIndexReady,
    slugDialog,
    repoNotInOrca,
    lookupSlug,
    selectedRepoIds
  })
  if (missingDialogs.slugDialog !== slugDialog) {
    setSlugDialog(missingDialogs.slugDialog)
  }
  if (missingDialogs.repoNotInOrca !== repoNotInOrca) {
    setRepoNotInOrca(missingDialogs.repoNotInOrca)
  }

  const buildOrigin = useCallback(
    (row: GitHubProjectRow): GitHubItemDialogProjectOrigin | null => {
      if (!table || !currentCacheKey) {
        return null
      }
      if (row.itemType !== 'ISSUE' && row.itemType !== 'PULL_REQUEST') {
        return null
      }
      if (row.content.number == null || !row.content.repository) {
        return null
      }
      const [owner, repo] = row.content.repository.split('/')
      if (!owner || !repo) {
        return null
      }
      return {
        owner,
        repo,
        host: githubProjectHost(table.project.host),
        number: row.content.number,
        type: row.itemType === 'PULL_REQUEST' ? 'pr' : 'issue',
        projectId: table.project.id,
        projectItemId: row.id,
        cacheKey: currentCacheKey
      }
    },
    [currentCacheKey, table]
  )

  const resolveRow = useCallback(
    (row: GitHubProjectRow) => {
      if (!table) {
        return null
      }
      return resolveSelectedProjectRowRepo({
        row,
        lookupSlugMatches,
        host: table.project.host,
        slugIndexReady,
        selectedRepoIds
      })
    },
    [lookupSlugMatches, selectedRepoIds, slugIndexReady, table]
  )
  const openUrlWithMessage = useCallback((row: GitHubProjectRow, message: string) => {
    if (row.content.url) {
      openAppHttpLink(row.content.url)
    }
    toast.message(message)
  }, [])
  const messageForResolution = useCallback(
    (row: GitHubProjectRow, status: string): boolean => {
      const message =
        status === 'loading'
          ? translate(
              'auto.components.github.project.ProjectViewWrapper.f352abf7c3',
              'Repository list is updating.'
            )
          : status === 'unselected_match'
            ? translate(
                'auto.components.github.project.ProjectViewWrapper.1ce21b8cff',
                'This item is outside the selected repositories.'
              )
            : status === 'ambiguous_selected_match'
              ? translate(
                  'auto.components.github.project.ProjectViewWrapper.030de75bc5',
                  'This item matches multiple selected repositories.'
                )
              : null
      if (!message) {
        return false
      }
      openUrlWithMessage(row, message)
      return true
    },
    [openUrlWithMessage]
  )

  const openDialog = useCallback(
    (row: GitHubProjectRow) => {
      if (row.itemType === 'DRAFT_ISSUE') {
        setOpenDraftId(row.id)
        return
      }
      const origin = buildOrigin(row)
      if (!origin) {
        if (row.content.url) {
          openAppHttpLink(row.content.url)
        }
        return
      }
      const resolution = resolveRow(row)
      if (!resolution || messageForResolution(row, resolution.status)) {
        return
      }
      if (resolution.status === 'no_global_match') {
        setSlugDialog({ origin })
      } else if (resolution.status === 'selected_match' && table) {
        const workItem = buildProjectWorkItem(row, resolution.repo, table.project.host)
        if (workItem) {
          setDialogRepoItem({
            workItem,
            repoPath: resolution.repo.path,
            repoId: resolution.repo.id,
            viewId,
            origin,
            openAct: nextGitHubItemOpenAct(workItem)
          })
        }
      }
    },
    [buildOrigin, messageForResolution, resolveRow, table, viewId]
  )

  const startWork = useCallback(
    (row: GitHubProjectRow) => {
      const origin = buildOrigin(row)
      const resolution = resolveRow(row)
      if (!origin || !resolution || messageForResolution(row, resolution.status)) {
        return
      }
      if (resolution.status === 'no_global_match') {
        setRepoNotInOrca({
          owner: origin.owner,
          repo: origin.repo,
          host: origin.host,
          url: row.content.url ?? null
        })
        return
      }
      if (resolution.status !== 'selected_match' || !table) {
        return
      }
      const workItem = buildProjectWorkItem(row, resolution.repo, table.project.host)
      if (!workItem) {
        return
      }
      // Project actions start work immediately; TaskPage’s background creation flow does not apply.
      void launchWorkItemDirect({
        item: workItem,
        repoId: resolution.repo.id,
        launchSource: 'task_page',
        telemetrySource: 'sidebar',
        openModalFallback: () => {
          if (row.content.url) {
            openAppHttpLink(row.content.url)
          }
        }
      })
    },
    [buildOrigin, messageForResolution, resolveRow, table]
  )

  return {
    resolvedDialogRepoItem,
    dialogSourceContext,
    missingDialogs,
    openDraft,
    setOpenDraftId,
    setDialogRepoItem,
    setSlugDialog,
    setRepoNotInOrca,
    openDialog,
    startWork,
    ...rowMutations
  }
}
