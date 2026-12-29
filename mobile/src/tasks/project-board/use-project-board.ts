import { useProjectBoardRepositories } from './use-project-board-repositories'
import { useProjectBoardRows } from './use-project-board-rows'
import type { ProjectBoardState } from './use-project-board-state'

/** The GitHub project board: which project and view is open, its table and rows, and its pickers. */
export function useProjectBoard(
  screen: Parameters<typeof useProjectBoardRepositories>[0] &
    Parameters<typeof useProjectBoardRows>[0],
  state: ProjectBoardState
) {
  const repositories = useProjectBoardRepositories(screen, state)
  const rows = useProjectBoardRows(screen, state, repositories)
  return { ...state, ...repositories, ...rows }
}

export type ProjectBoard = ReturnType<typeof useProjectBoard>
