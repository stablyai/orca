import { useMemo, useState } from 'react'
import {
  getOptInOnlyExperimentVisibility,
  type OptInOnlyExperimentVisibility
} from './experimental-search'

/** Which opt-in-only experiment rows one Settings visit shows, in the pane and in Settings search.
 *  A row that was on at any point in the visit stays until Settings closes, so switching it off,
 *  leaving the section or searching never strands the user mid-visit. The next visit starts again
 *  from getOptInOnlyExperimentVisibility. */
export function useOptInOnlyExperimentRows(
  settings: Parameters<typeof getOptInOnlyExperimentVisibility>[0],
  hiddenExperimentalUnlocked: boolean
): OptInOnlyExperimentVisibility {
  const live = getOptInOnlyExperimentVisibility(settings)
  // Why preload flag instead of getStatus IPC: activeInSession is fixed at boot, so checking it avoids disk probes and broadcasts on every Settings open.
  const bunAotActiveInSession = window.api?.app?.bunAotRuntime?.activeInSession === true
  const [seenOn, setSeenOn] = useState(() => ({
    agentDashboard: live.agentDashboard,
    bunAotRuntime: live.bunAotRuntime || bunAotActiveInSession
  }))
  // Why during render: settings can load after Settings mounts, and a later switch-on must latch too.
  if (
    (live.agentDashboard && !seenOn.agentDashboard) ||
    (live.bunAotRuntime && !seenOn.bunAotRuntime)
  ) {
    setSeenOn({
      agentDashboard: seenOn.agentDashboard || live.agentDashboard,
      bunAotRuntime: seenOn.bunAotRuntime || live.bunAotRuntime
    })
  }
  const agentDashboard = hiddenExperimentalUnlocked || seenOn.agentDashboard || live.agentDashboard
  // Why no unlock: the runtime is paused for new opt-ins, so Option-click must not offer it.
  const bunAotRuntime = seenOn.bunAotRuntime || live.bunAotRuntime || bunAotActiveInSession
  return useMemo(() => ({ agentDashboard, bunAotRuntime }), [agentDashboard, bunAotRuntime])
}
