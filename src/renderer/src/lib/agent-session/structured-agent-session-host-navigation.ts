import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeNavigationTarget } from '../../../../shared/remote-runtime/session-graph/runtime-navigation'

/** This window is the local host's window and already shows the chat; a host-window navigation would
 *  echo back late and could re-select it over a newer pick, so the person types into the wrong chat. */
export function structuredChatActivationNavigation(
  target: RuntimeClientTarget,
  shownHere: boolean
): RuntimeNavigationTarget | undefined {
  return shownHere && target.kind === 'local' ? 'clients' : undefined
}
