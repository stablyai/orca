import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  declineWslDriveRuntimeGlobalAsk,
  markWslDriveRuntimeAskAnswered,
  snoozeWslDriveRuntimeAsk
} from '../../../../shared/wsl-move/wsl-drive-runtime-ask'
import type { AskWriteDeps } from './wsl-drive-runtime-ask-writes'

export const WSL_DRIVE_ASK_CARD_CLASS =
  'mx-2 mb-2 shrink-0 rounded-md border border-border bg-worktree-sidebar-accent/40 p-2.5 text-worktree-sidebar-foreground'

/** The store's current state and writes, read at click time. */
export function storeAskWriteDeps(): AskWriteDeps {
  const state = useAppStore.getState()
  return {
    projects: state.projects,
    repos: state.repos,
    worktreePathsByRepo: Object.fromEntries(
      Object.entries(selectWorktreesByRepo(state)).map(([repoId, worktrees]) => [
        repoId,
        worktrees.map((worktree) => worktree.path)
      ])
    ),
    settings: state.settings,
    updateProject: state.updateProject,
    updateSettingsOrThrow: state.updateSettingsOrThrow,
    warn: (message, error) => console.warn(message, error)
  }
}

/** "Not now" writes only the snooze, which holds every one of these asks back; a project's card also counts as answered. */
export async function notNowWslDriveRuntimeAsk(projectId?: string): Promise<void> {
  const { settings, updateSettingsOrThrow, projects } = useAppStore.getState()
  const state = snoozeWslDriveRuntimeAsk(settings?.wslDriveRuntimeAsk, Date.now())
  const live = projects.map((project) => project.id)
  await updateSettingsOrThrow({
    wslDriveRuntimeAsk: projectId ? markWslDriveRuntimeAskAnswered(state, projectId, live) : state
  })
}

/** "Don't ask again" on the global card, saved to this profile's settings so it survives restarts. */
export async function declineWslDriveRuntimeGlobalDefaultAsk(): Promise<void> {
  const { settings, updateSettingsOrThrow } = useAppStore.getState()
  await updateSettingsOrThrow({
    wslDriveRuntimeAsk: declineWslDriveRuntimeGlobalAsk(settings?.wslDriveRuntimeAsk)
  })
}

export async function answerWslDriveRuntimeAsk(projectId: string): Promise<void> {
  const { settings, updateSettingsOrThrow, projects } = useAppStore.getState()
  await updateSettingsOrThrow({
    wslDriveRuntimeAsk: markWslDriveRuntimeAskAnswered(
      settings?.wslDriveRuntimeAsk,
      projectId,
      projects.map((project) => project.id)
    )
  })
}

export function askSaveFailedToast(): void {
  toast.error(translate('wslDriveRuntimeAsk.saveFailed', "Couldn't save your choice. Try again."))
}
