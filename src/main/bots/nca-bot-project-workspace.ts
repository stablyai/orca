import type { Bot } from '../../shared/bot-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { getRepoMainWorktreeId } from '../../shared/worktree/id'
import type { BotProjectRuntimeEnvStore } from './bot-project-runtime-env'

/** A folder project may include several Git members under one source directory. */
export function ncaBotProjectWorkspace(
  bot: Pick<Bot, 'projectId'>,
  store: BotProjectRuntimeEnvStore | undefined
): string | undefined {
  const project = bot.projectId && store?.getProjects?.().find((p) => p.id === bot.projectId)
  if (!project || project.sourceRepoIds?.length !== 1) {
    return undefined
  }
  const repo = store?.getRepo?.(project.sourceRepoIds[0])
  if (!repo?.path || getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  const setups =
    store
      ?.getProjectHostSetups?.()
      .filter(
        (s) =>
          s.projectId === project.id && s.hostId === LOCAL_EXECUTION_HOST_ID && s.repoId === repo.id
      ) ?? []
  if (setups.length > 1 || setups.some((s) => s.setupState !== 'ready' || s.path !== repo.path)) {
    return undefined
  }
  return `id:${getRepoMainWorktreeId(repo)}`
}
