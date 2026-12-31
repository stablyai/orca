import { translate } from '../../i18n/mobile-i18n'
import type { ListAndDetailEffectsModel as ItemDetailLoadingModel } from '../task-list/use-mobile-tasks-list-and-detail-effects'
import { useEffect } from 'react'
import type { OpenProjectRow } from './use-open-project-row'
import type { ProjectBoard } from './use-project-board'
import { projectRowType, splitRepositorySlug } from '../item-detail/mobile-tasks-item-mapping'
import { githubProjectRowDetailRead } from './mobile-task-project-board-operations'

/** Loads the open row's details. */
export function useMobileTasksProjectDetailLoading(
  screen: Pick<ItemDetailLoadingModel, 'client' | 'tasksSupported'>,
  openRow: Pick<
    OpenProjectRow,
    | 'projectRowItem'
    | 'setProjectRowDetail'
    | 'setProjectRowDetailError'
    | 'setProjectRowDetailLoading'
  >,
  board: Pick<ProjectBoard, 'activeGitHubProjectHost'>
) {
  const { activeGitHubProjectHost } = board
  const { client, tasksSupported } = screen
  const {
    projectRowItem,
    setProjectRowDetail,
    setProjectRowDetailError,
    setProjectRowDetailLoading
  } = openRow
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
          type,
          withMergeMethods: true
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
        setProjectRowDetail({
          provider: 'github',
          body: result.details.body ?? '',
          imageUrls: result.details.bodyImageUrls,
          comments: result.details.comments ?? [],
          labels: result.details.item?.labels ?? projectRowItem.content.labels.map((l) => l.name),
          assignees: result.details.assignees ?? [],
          headSha: result.details.headSha,
          mergeMethodSettings: result.details.item?.mergeMethodSettings,
          checks: result.details.checks ?? []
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
  }, [activeGitHubProjectHost, client, projectRowItem, tasksSupported])
}
