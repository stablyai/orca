import { useTerminalStartupMeasurementState } from '../mounting/use-terminal-startup-measurement-state'
import { useRestoredBannerPaneState } from '../session-restore/use-restored-banner-pane-state'
import { useQueuedIssueCommandSplit } from '../layout/split/use-queued-issue-command-split'
import { useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useLinkRoutingPreferenceDialog } from '@/components/link-actions/link-routing-preference-dialog-context'
import { isWindowsUserAgent } from '../../../app-shell/platform/user-agent-platform'
import { useTerminalPaneStoreActions } from './use-terminal-pane-store-actions'
import type { TerminalPaneGroups } from './terminal-pane-groups'

export function useTerminalPaneStoreBindings({
  tabSurface,
  savedTab
}: Pick<TerminalPaneGroups, 'tabSurface' | 'savedTab'>) {
  const { expectedLayoutLeafIds, restoredLayout } = savedTab
  const storeActions = useTerminalPaneStoreActions()
  const expectedLayoutLeafIdsAttr =
    expectedLayoutLeafIds.length > 0 ? expectedLayoutLeafIds.join(' ') : undefined
  const initialLayoutRef = useRef(restoredLayout)
  const settings = useAppStoreKey('settings')
  const requestLinkRoutingPreference = useLinkRoutingPreferenceDialog()
  const keybindings = useAppStoreKey('keybindings')
  const rightClickToPaste = settings?.terminalRightClickToPaste ?? isWindowsUserAgent()
  const forceBracketedMultilineTextPaste = isWindowsUserAgent()

  const { startup, shouldMeasureHiddenStartup, setShouldMeasureHiddenStartup } =
    useTerminalStartupMeasurementState({ tabSurface })

  const { sessionRestoredBannerPaneIds, setSessionRestoredBannerPaneIds } =
    useRestoredBannerPaneState()

  const { issueCommandSplit } = useQueuedIssueCommandSplit({ tabSurface })

  return {
    storeActions,
    config: {
      settings,
      requestLinkRoutingPreference,
      keybindings,
      rightClickToPaste,
      forceBracketedMultilineTextPaste
    },
    launch: {
      expectedLayoutLeafIdsAttr,
      initialLayoutRef,
      startup,
      shouldMeasureHiddenStartup,
      setShouldMeasureHiddenStartup,
      issueCommandSplit
    },
    restoredBanner: {
      sessionRestoredBannerPaneIds,
      setSessionRestoredBannerPaneIds
    }
  }
}
