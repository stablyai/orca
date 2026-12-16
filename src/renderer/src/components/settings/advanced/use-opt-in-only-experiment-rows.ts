import { useEffect, useMemo, useState } from 'react'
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
  const [seenOn, setSeenOn] = useState(live)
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
  // Why: switching the runtime off applies on restart, so its row stays while this session runs on it.
  useEffect(() => {
    let mounted = true
    void window.api?.app?.bunAotRuntime
      ?.getStatus()
      .then((status) => {
        if (mounted && status.activeInSession) {
          setSeenOn((prev) => ({ ...prev, bunAotRuntime: true }))
        }
      })
      .catch(() => {})
    return () => {
      mounted = false
    }
  }, [])
  const agentDashboard = hiddenExperimentalUnlocked || seenOn.agentDashboard || live.agentDashboard
  // Why no unlock: the runtime is paused for new opt-ins, so Option-click must not offer it.
  const bunAotRuntime = seenOn.bunAotRuntime || live.bunAotRuntime
  return useMemo(() => ({ agentDashboard, bunAotRuntime }), [agentDashboard, bunAotRuntime])
}
