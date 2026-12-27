import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'
import type { CreateWorktreeResult } from '../../../../shared/worktree/create-types'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import type { ActivateWorktreeContext } from '../../client/events/runtime-notifier-contract'
import type { createRuntimeFolderWorktree } from '../creation/runtime-folder-worktree-create'
import type { startRuntimeLocalWorktreeTerminals } from './runtime-local-worktree-terminal-startup'

type FolderActivation = Parameters<typeof createRuntimeFolderWorktree>[0]['deps']['activate']
type LocalActivation = Parameters<typeof startRuntimeLocalWorktreeTerminals>[0]['ports']['activate']

type NotifyActivation = (
  repoId: string,
  worktreeId: string,
  setup?: CreateWorktreeResult['setup'],
  startup?: WorktreeStartupLaunch,
  defaultTabs?: CreateWorktreeResult['defaultTabs'],
  navigation?: RuntimeNavigationTarget,
  providesInitialSurface?: boolean,
  context?: ActivateWorktreeContext
) => void

export function createdWorkspaceActivationCallbacks(
  notify: NotifyActivation,
  navigation?: RuntimeNavigationTarget,
  context?: ActivateWorktreeContext
): { folder: FolderActivation; local: LocalActivation } {
  const createContext: ActivateWorktreeContext = { ...context, fromCreate: true }
  const folder: FolderActivation = (repoId, worktreeId, setup, startup, providesInitialSurface) =>
    notify(
      repoId,
      worktreeId,
      setup,
      startup,
      undefined,
      navigation,
      providesInitialSurface,
      createContext
    )
  const local: LocalActivation = (
    repoId,
    worktreeId,
    startup,
    failedSetup,
    failedDefaultTabs,
    providesInitialSurface
  ) =>
    notify(
      repoId,
      worktreeId,
      failedSetup,
      startup,
      failedDefaultTabs,
      navigation,
      providesInitialSurface,
      createContext
    )
  return { folder, local }
}

// A create someone asked for starts its terminals as theirs; an automation's stay background.
export function wslUserAct(args: { wslUserAct?: true }): { wslUserAct?: true } {
  return args.wslUserAct ? { wslUserAct: true } : {}
}
