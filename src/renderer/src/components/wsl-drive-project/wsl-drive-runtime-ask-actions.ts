import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  projectsPinnedBeforeGlobalSwitch,
  snoozeWslDriveRuntimeAsk
} from '../../../../shared/wsl-move/wsl-drive-runtime-ask'

export const WSL_DRIVE_ASK_CARD_CLASS =
  'mx-2 mb-2 shrink-0 rounded-md border border-border bg-worktree-sidebar-accent/40 p-2.5 text-worktree-sidebar-foreground'

/** "Not now" writes only the snooze; the runtime and project stay exactly as they were. */
export async function notNowWslDriveRuntimeAsk(
  target: { projectId: string } | 'global-default'
): Promise<void> {
  const { settings, updateSettingsOrThrow } = useAppStore.getState()
  const wslDriveRuntimeAsk = snoozeWslDriveRuntimeAsk(
    settings?.wslDriveRuntimeAsk,
    target,
    Date.now()
  )
  await updateSettingsOrThrow({ wslDriveRuntimeAsk })
}

/** False when a write failed; the default then stays WSL, so the ask shows again. */
export async function switchGlobalDefaultToWindows(): Promise<boolean> {
  const { projects, repos, settings, updateProject, updateSettingsOrThrow } = useAppStore.getState()
  try {
    // Projects inheriting WSL keep it until their own ask; only new projects get Windows.
    for (const pin of projectsPinnedBeforeGlobalSwitch(
      projects,
      repos,
      settings?.localWindowsRuntimeDefault
    )) {
      const saved = await updateProject(
        pin.projectId,
        { localWindowsRuntimePreference: pin.preference },
        LOCAL_EXECUTION_HOST_ID
      )
      if (saved === false) {
        return false
      }
    }
    await updateSettingsOrThrow({ localWindowsRuntimeDefault: { kind: 'windows-host' } })
    return true
  } catch {
    return false
  }
}
