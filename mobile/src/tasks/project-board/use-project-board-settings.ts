import { useCallback } from 'react'
import { taskSettingsWrite } from '../screen-state/mobile-task-runtime-operations'
import type { ClientSettingsActionsModel } from '../screen-state/use-mobile-tasks-client-settings-actions'
import {
  toMobileGitHubProjectSettingsWrite,
  type GitHubProjectSettings
} from './github-project-reference'
import type { ProjectBoardState } from './use-project-board-state'

/** Saves the board's pinned, recent and active projects, and the fields hidden per view. */
export function useProjectBoardSettings(
  screen: Pick<
    ClientSettingsActionsModel,
    'client' | 'keepSettings' | 'persistTaskResumeState' | 'taskUiReady'
  >,
  state: Pick<
    ProjectBoardState,
    'setGithubProjectHiddenFieldIdsByView' | 'setGithubProjectSettings'
  >,
  githubProjectFieldVisibilityScope: string | null
) {
  const { client, keepSettings, persistTaskResumeState, taskUiReady } = screen
  const { setGithubProjectHiddenFieldIdsByView, setGithubProjectSettings } = state
  const toggleGitHubProjectFieldVisibility = useCallback(
    (fieldId: string) => {
      if (!githubProjectFieldVisibilityScope) {
        return
      }
      setGithubProjectHiddenFieldIdsByView((current) => {
        const hidden = new Set(current[githubProjectFieldVisibilityScope] ?? [])
        if (hidden.has(fieldId)) {
          hidden.delete(fieldId)
        } else {
          hidden.add(fieldId)
        }
        const next = { ...current }
        if (hidden.size === 0) {
          delete next[githubProjectFieldVisibilityScope]
        } else {
          next[githubProjectFieldVisibilityScope] = [...hidden]
        }
        persistTaskResumeState({ githubProjectHiddenFieldIdsByView: next })
        return next
      })
    },
    [githubProjectFieldVisibilityScope, persistTaskResumeState]
  )

  const persistGitHubProjectSettings = useCallback(
    (nextSettings: GitHubProjectSettings) => {
      setGithubProjectSettings(nextSettings)
      if (!client || !taskUiReady) {
        return
      }
      keepSettings({ githubProjects: nextSettings })
      // Mobile does not edit tab order; omit it so stale hydrated state never overwrites desktop order.
      void taskSettingsWrite
        .request(client, { githubProjects: toMobileGitHubProjectSettingsWrite(nextSettings) })
        .catch(() => {
          // Project selection remains usable in this session.
        })
    },
    [client, keepSettings, taskUiReady]
  )

  return { toggleGitHubProjectFieldVisibility, persistGitHubProjectSettings }
}

export type ProjectBoardSettings = ReturnType<typeof useProjectBoardSettings>
