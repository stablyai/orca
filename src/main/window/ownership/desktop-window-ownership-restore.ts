import type { BrowserWindow } from 'electron'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import type {
  PlannedSecondaryRestoreWindow,
  SecondaryAppWindowKind
} from '../window-list/window-list-types'
import type { WindowOwnershipService } from '../../runtime/window-ownership/window-ownership'

export function registerDesktopWindowOwnershipRestore(params: {
  readonly ownership: WindowOwnershipService
  readonly openSecondaryWindow: (args: {
    readonly kind: SecondaryAppWindowKind
    readonly windowKey: string
    readonly title?: string | null
    readonly bounds?: PlannedSecondaryRestoreWindow['bounds']
    readonly maximized?: boolean
    readonly fullScreen?: boolean
    readonly showOnReady: boolean
  }) => BrowserWindow
}): () => void {
  const { ownership, openSecondaryWindow } = params
  const unregisterRestoreFilter = appWindowList.registerRestoreFilter((record) => {
    const restored = ownership.getRestoredWindowRecord(record.windowKey)
    if (!restored || restored.kind !== record.kind) {
      return { restorable: false }
    }
    return { restorable: true, payload: restored.payload }
  })

  const openRestored = (planned: PlannedSecondaryRestoreWindow): BrowserWindow | null => {
    if (
      planned.kind !== 'project' &&
      planned.kind !== 'bot' &&
      planned.kind !== 'workspace' &&
      planned.kind !== 'tab'
    ) {
      return null
    }
    const restoredClaims = ownership.getRestoredWindowRecord(planned.windowKey)?.payload.claims
    const title = restoredClaims ? ownership.describeClaimsTitle(restoredClaims) : null
    return openSecondaryWindow({
      kind: planned.kind,
      windowKey: planned.windowKey,
      title,
      bounds: planned.bounds,
      maximized: planned.maximized,
      fullScreen: planned.fullScreen,
      showOnReady: true
    })
  }
  const unregisterProjectOpener = appWindowList.registerSecondaryWindowOpener(
    'project',
    openRestored
  )
  const unregisterBotOpener = appWindowList.registerSecondaryWindowOpener('bot', openRestored)
  const unregisterWorkspaceOpener = appWindowList.registerSecondaryWindowOpener(
    'workspace',
    openRestored
  )

  const unregisterTabOpener = appWindowList.registerSecondaryWindowOpener('tab', openRestored)

  return () => {
    unregisterRestoreFilter()
    unregisterProjectOpener()
    unregisterBotOpener()
    unregisterWorkspaceOpener()
    unregisterTabOpener()
  }
}
