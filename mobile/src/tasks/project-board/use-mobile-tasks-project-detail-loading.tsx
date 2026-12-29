import { translate } from '../../i18n/mobile-i18n'
import type { ItemDetailMetadataEffectsModel as ItemDetailLoadingModel } from '../item-detail/use-mobile-tasks-item-detail-metadata-effects'
import { useEffect, useLayoutEffect } from 'react'
import type { OpenProjectRow } from './use-open-project-row'
import type { ProjectBoard } from './use-project-board'
import type { ProjectRowEditorState } from './use-project-row-editor-state'
import { projectRowType, splitRepositorySlug } from '../item-detail/mobile-tasks-item-mapping'
import { githubProjectRowDetailRead } from './mobile-task-project-board-operations'

/** Loads the open row's details, and starts its drafts anew when another row opens. */
export function useMobileTasksProjectDetailLoading(
  screen: Pick<
    ItemDetailLoadingModel,
    | 'client'
    | 'resetPrFiles'
    | 'setExpandedPrFilePath'
    | 'setPrFileCommentDrafts'
    | 'tasksSupported'
  >,
  openRow: Pick<
    OpenProjectRow,
    | 'projectRowDetailRefreshSeq'
    | 'projectRowItem'
    | 'setProjectRowDetail'
    | 'setProjectRowDetailError'
    | 'setProjectRowDetailLoading'
  >,
  board: Pick<ProjectBoard, 'activeGitHubProjectHost' | 'githubProjectTable'>,
  resetProjectRowDrafts: ProjectRowEditorState['resetProjectRowDrafts']
) {
  const { activeGitHubProjectHost, githubProjectTable } = board
  const { client, resetPrFiles, setExpandedPrFilePath, setPrFileCommentDrafts, tasksSupported } =
    screen
  const {
    projectRowDetailRefreshSeq,
    projectRowItem,
    setProjectRowDetail,
    setProjectRowDetailError,
    setProjectRowDetailLoading
  } = openRow
  useLayoutEffect(() => {
    resetPrFiles()
  }, [projectRowItem, client, projectRowDetailRefreshSeq, resetPrFiles])
  // Keyed on row id: field edits, merges and reconnects hand over a new object for the same row.
  const projectRowId = projectRowItem?.id ?? null
  useEffect(() => {
    resetProjectRowDrafts(projectRowItem, githubProjectTable)
    setExpandedPrFilePath(null)
    setPrFileCommentDrafts({})
  }, [projectRowId])

  useEffect(() => {
    if (!projectRowItem) {
      setProjectRowDetail(null)
      setProjectRowDetailLoading(false)
      setProjectRowDetailError('')
      return
    }

    const type = projectRowType(projectRowItem)
    const slug = splitRepositorySlug(projectRowItem.content.repository)
    setProjectRowDetail(null)
    setProjectRowDetailError('')

    if (!tasksSupported || !client || !type || !slug || !projectRowItem.content.number) {
      setProjectRowDetailLoading(false)
      return
    }

    let stale = false
    setProjectRowDetailLoading(true)

    void githubProjectRowDetailRead
      .request(
        client,
        {
          owner: slug.owner,
          repo: slug.repo,
          host: activeGitHubProjectHost,
          number: projectRowItem.content.number,
          type
        },
        { timeoutMs: 30_000 }
      )
      .then((response) => {
        if (stale) {
          return
        }
        const result = githubProjectRowDetailRead.interpret(response)
        if (!result.ok) {
          throw new Error(result.error.message)
        }
        // Forward reviewDecision unchanged: null and absence represent distinct review states.
        setProjectRowDetail({
          provider: 'github',
          body: result.details.body ?? '',
          imageUrls: result.details.bodyImageUrls,
          comments: result.details.comments ?? [],
          labels: result.details.item?.labels ?? projectRowItem.content.labels.map((l) => l.name),
          assignees: result.details.assignees ?? [],
          reviewDecision: result.details.item?.reviewDecision,
          reviewRequests: result.details.item?.reviewRequests ?? [],
          latestReviews: result.details.item?.latestReviews ?? [],
          headSha: result.details.headSha,
          baseSha: result.details.baseSha,
          pullRequestId: result.details.pullRequestId,
          checks: result.details.checks ?? [],
          files: result.details.files ?? []
        })
      })
      .catch((err) => {
        if (!stale) {
          setProjectRowDetailError(
            err instanceof Error
              ? err.message
              : translate('tasks.itemDetail.loadFailed', 'Failed to load details')
          )
        }
      })
      .finally(() => {
        if (!stale) {
          setProjectRowDetailLoading(false)
        }
      })

    return () => {
      stale = true
    }
  }, [activeGitHubProjectHost, client, projectRowDetailRefreshSeq, projectRowItem, tasksSupported])
}
