import { memo, useEffect } from 'react'
import { HostScreenView } from './host-screen-view'
import { type HostScreenProps, useHostScreenController } from './use-host-screen-controller'

// Share this module between native sidebar and page route; importing the native route reaches requireNativeViewManager and throws in browsers.
export const HostScreen = memo(function HostScreen({
  onCovered,
  ...props
}: HostScreenProps & { onCovered?: (covered: boolean) => void }) {
  const controller = useHostScreenController(props)
  const { actions, newBot, state } = controller
  const covered =
    newBot.hostId !== null ||
    state.showWorkspaceOptions ||
    state.showNewWorktree ||
    state.confirmRemoveHost ||
    state.sharedLinksOpen ||
    [state.actionTarget, actions.deleteFailure, actions.archiveTrustRequest].some(Boolean)
  useEffect(() => {
    onCovered?.(covered)
    return () => onCovered?.(false)
  }, [covered, onCovered])
  return <HostScreenView controller={controller} />
})
