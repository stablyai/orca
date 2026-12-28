import { useEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useClosedEditorTabCleanup } from '../components/editor/model-lifetime/retention/useClosedEditorTabCleanup'
import { returnStructuredAgentSessionSendIfLost } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-lost-send-return'
import { registerStructuredAgentSessionLostSendReturn } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-send-dispatch'
import { useIpcEvents } from '@/app-shell/ipc-events/useIpcEvents'
import { useAppMenuPaste } from '../hooks/clipboard/menu/useAppMenuPaste'
import { useCleanSelectionCopy } from '../hooks/clipboard/useCleanSelectionCopy'
import { useAppMenuSelectionActions } from '../hooks/app-commands/useAppMenuSelectionActions'
import { useMouseHistoryButtons } from '@/app-shell/app-commands/mouse-history-buttons'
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
import { useBotHomeTabPlacement } from '../components/bots/home-chat/bot-home-tab-placement'
import { useUnsavedEditorHostReport } from '../runtime/workspace-cleanup/unsaved-editor-host-report'

/** Keep subscriptions above surfaces that unmount or never appear on Landing. */
export function useAppShellServices(): void {
  const primarySelectionMiddleClickPaste = useAppStoreKey('settings', (settings) =>
    resolvePrimarySelectionMiddleClickPaste(settings?.primarySelectionMiddleClickPaste)
  )

  useEffect(() => {
    registerStructuredAgentSessionLostSendReturn(returnStructuredAgentSessionSendIfLost)
  }, [])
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
  useCleanSelectionCopy()
  useAppMenuSelectionActions()
  useMouseHistoryButtons()
  useLargeTextControlPaste()
  usePrimarySelectionPaste(primarySelectionMiddleClickPaste)
}
