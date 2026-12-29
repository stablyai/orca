import { useCallback } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import type { GitHubWorkItem } from '../mobile-tasks-provider-detail-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import {
  englishStatusFallback,
  projectRowStatusLabel,
  projectRowType,
  splitRepositorySlug
} from '../item-detail/mobile-tasks-item-mapping'
import type { WorkspaceCreation } from '../workspace-creation/use-workspace-creation'
import type { ItemDetailMetadataEffectsModel } from '../item-detail/use-mobile-tasks-item-detail-metadata-effects'
import type { OpenProjectRow } from './use-open-project-row'
import type { ProjectBoard } from './use-project-board'

/** Opens the create workspace form for a board row, or says that its repository is not in Orca. */
export function useCreateWorkspaceFromProjectRow(
  screen: Pick<
    ItemDetailMetadataEffectsModel & ProjectBoard & OpenProjectRow,
    | 'activeGitHubProjectHost'
    | 'findProjectRowRepo'
    | 'setError'
    | 'setProjectRepoNotInOrca'
    | 'tasksSupported'
  >,
  openWorkspaceCreate: WorkspaceCreation['openWorkspaceCreate']
) {
  const {
    activeGitHubProjectHost,
    findProjectRowRepo,
    setError,
    setProjectRepoNotInOrca,
    tasksSupported
  } = screen
  return useCallback(
    async (row: GitHubProjectRow, githubHost?: string): Promise<void> => {
      if (!tasksSupported) {
        return
      }
      const kind = projectRowType(row)
      const repo = findProjectRowRepo(row, githubHost)
      if (!kind || !row.content.number || !row.content.url) {
        setError(
          translate(
            'tasks.projectBoard.addRepoBeforeCreateWorkspace',
            'Add the project item repository to Orca before creating a workspace.'
          )
        )
        return
      }
      if (!repo) {
        const slug = splitRepositorySlug(row.content.repository)
        setProjectRepoNotInOrca({
          owner: slug?.owner ?? 'Unknown',
          repo: slug?.repo ?? row.content.repository ?? 'repository',
          url: row.content.url ?? null,
          ...(slug ? { row, githubHost: githubHost ?? activeGitHubProjectHost } : {})
        })
        return
      }
      const state: GitHubWorkItem['state'] =
        row.content.state === 'MERGED'
          ? 'merged'
          : row.content.state === 'CLOSED'
            ? 'closed'
            : row.content.isDraft
              ? 'draft'
              : 'open'
      const source: GitHubWorkItem = {
        id: row.id,
        type: kind,
        number: row.content.number,
        title: row.content.title,
        state,
        url: row.content.url,
        labels: row.content.labels.map((label) => label.name),
        updatedAt: row.updatedAt,
        author: null,
        repoId: repo.id,
        repoName: repo.displayName
      }
      openWorkspaceCreate({
        key: `github-project:${row.id}`,
        provider: 'github',
        title: row.content.title,
        subtitle: `${repo.displayName} #${row.content.number}`,
        status: projectRowStatusLabel(row, englishStatusFallback),
        updatedAt: row.updatedAt,
        source
      })
    },
    [findProjectRowRepo, openWorkspaceCreate, tasksSupported]
  )
}

export type CreateWorkspaceFromProjectRow = ReturnType<typeof useCreateWorkspaceFromProjectRow>
