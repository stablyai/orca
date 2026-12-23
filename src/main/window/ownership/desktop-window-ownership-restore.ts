import type { BrowserWindow } from 'electron'
import { pickBotChatFoldsForClaims } from '../../../shared/ui-chrome/bot-fold-carryover'
import { encodeWindowOwnershipPayload } from '../../../shared/window-ownership/window-claims'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import type {
  PlannedSecondaryRestoreWindow,
  SecondaryAppWindowKind
} from '../window-list/window-list-types'
import type { DesktopRestoredWindowRecord } from './desktop-window-ownership-core'

export function registerDesktopWindowOwnershipRestore(params: {
  readonly restoredWindow: (windowKey: string) => DesktopRestoredWindowRecord | undefined
  readonly openSecondaryWindow: (args: {
    readonly kind: SecondaryAppWindowKind
    readonly windowKey: string
    readonly title?: string | null
    readonly bounds?: PlannedSecondaryRestoreWindow['bounds']
    readonly maximized?: boolean
    readonly fullScreen?: boolean
    readonly showOnReady: boolean
  }) => BrowserWindow
  readonly nativeSettings?: NativeSettingsProjection | null
}): () => void {
  const { restoredWindow, openSecondaryWindow, nativeSettings } = params
  const isSidebarKind = (kind: string): boolean => kind === 'bot' || kind === 'workspace'
  const unregisterRestoreFilter = appWindowList.registerRestoreFilter((record) => {
    const restored = restoredWindow(record.windowKey)
    if (
      !restored ||
      (restored.kind !== record.kind &&
        !(isSidebarKind(restored.kind) && isSidebarKind(record.kind)))
    ) {
      return { restorable: false }
    }
    return {
      restorable: true,
      ...(restored.kind !== record.kind ? { kind: restored.kind } : {}),
      payload: encodeWindowOwnershipPayload(restored.payload)
    }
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
    const restored = restoredWindow(planned.windowKey)
    const restoredClaims = restored?.payload.claims
    if (
      planned.ui?.botChatFolds === undefined &&
      nativeSettings &&
      restoredClaims &&
      restoredClaims.some((claim) => claim.kind === 'bot')
    ) {
      // Upgrade restore records saved before botChatFolds became per-window without copying unrelated bots.
      const legacyChatFolds = pickBotChatFoldsForClaims(
        nativeSettings.getUI().botChatFolds,
        restoredClaims
      )
      appWindowList.ui.update(planned.windowKey, { botChatFolds: legacyChatFolds })
    }
    return openSecondaryWindow({
      kind: planned.kind,
      windowKey: planned.windowKey,
      title: restored?.title ?? null,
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
