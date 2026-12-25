import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useClosedEditorTabCleanup } from '../components/editor/model-lifetime/retention/useClosedEditorTabCleanup'
import { useIpcEvents } from '../hooks/useIpcEvents'
import { useAppMenuPaste } from '../hooks/clipboard/menu/useAppMenuPaste'
import { useAppMenuSelectionActions } from '../hooks/app-commands/useAppMenuSelectionActions'
import { useMouseHistoryButtons } from '../hooks/app-commands/mouse-history-buttons'
import { useMiddleClickAutoscroll } from '../hooks/app-commands/middle-click-autoscroll'
import { useLargeTextControlPaste } from '../hooks/text-input/paste/useLargeTextControlPaste'
import {
  resolvePrimarySelectionMiddleClickPaste,
  usePrimarySelectionPaste
} from '../hooks/clipboard/primary-selection/usePrimarySelectionPaste'
import { useRadixBodyPointerEventsRecovery } from './useRadixBodyPointerEventsRecovery'
import { useLocalStructuredSessionTabsSync } from '../runtime/local-structured-session-tabs-sync/use-local-structured-session-tabs-sync'
import { useTeammateViewLifetime } from '../runtime/teammate-view/teammate-view-lifetime'
import { useHostStructuredAgentsSync } from '../runtime/native-chat/agent-catalogs/host-structured-agents-sync'
import { useCodexThreadNamesRefresh } from '../components/native-chat/session/status/codex-thread-names-refresh'
import { useHostModelCatalogSnapshotsSync } from '../runtime/native-chat/model-catalogs/host-model-catalog-snapshots-sync'
import { useRemoteRuntimeRecoveryTriggers } from '../runtime/hosts/connections/use-remote-runtime-recovery-triggers'
import { useTerminalViewerColorPublication } from '../components/terminal-pane/appearance/use-terminal-viewer-color-publication'
import { useBotHomeTabPlacement } from '../components/bots/bot-home-tab-placement'
import { useUnsavedEditorHostReport } from '../runtime/workspace-cleanup/unsaved-editor-host-report'

/** Keep subscriptions above surfaces that unmount or never appear on Landing. */
export function useAppShellServices(): void {
  const primarySelectionMiddleClickPaste = useAppStoreKey('settings', (settings) =>
    resolvePrimarySelectionMiddleClickPaste(settings?.primarySelectionMiddleClickPaste)
  )

  useClosedEditorTabCleanup()
  useRadixBodyPointerEventsRecovery()
  useLocalStructuredSessionTabsSync()
  useTeammateViewLifetime()
  useBotHomeTabPlacement()
  useHostStructuredAgentsSync()
  useCodexThreadNamesRefresh()
  useHostModelCatalogSnapshotsSync()
  useIpcEvents()
  useUnsavedEditorHostReport()
  useRemoteRuntimeRecoveryTriggers()
  useTerminalViewerColorPublication()
  useAppMenuPaste()
  useAppMenuSelectionActions()
  useMiddleClickAutoscroll()
  useMouseHistoryButtons()
  useLargeTextControlPaste()
  usePrimarySelectionPaste(primarySelectionMiddleClickPaste)
}
