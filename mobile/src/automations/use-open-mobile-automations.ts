import { useCallback } from 'react'
import type { HostStackRouteTarget } from '../navigation/host-stack-navigation'
import { useOpenHostStackRoute } from '../navigation/use-open-host-stack-route'

/** `create` opens the page straight into a new automation's editor, `automation` on that one's
 *  page, `run` on that run of `automation`, `runs` on the Runs list (of `automation` alone when
 *  given); `server` picks the server they live on instead of the paired host. */
export type AutomationsPageOptions = {
  create?: boolean
  automation?: string
  run?: string
  runs?: boolean
  server?: string
}

export function automationsPageRoute(
  hostId: string,
  options: AutomationsPageOptions = {}
): HostStackRouteTarget {
  return {
    name: '[hostId]/automations',
    params: {
      hostId,
      ...(options.create ? { new: '1' } : {}),
      ...(options.automation ? { automation: options.automation } : {}),
      ...(options.run ? { run: options.run } : {}),
      ...(options.runs ? { runs: '1' } : {}),
      ...(options.server ? { server: options.server } : {})
    }
  }
}

export function useOpenMobileAutomations(): (
  hostId: string,
  options?: AutomationsPageOptions
) => void {
  const openHostStackRoute = useOpenHostStackRoute()
  return useCallback(
    (hostId, options) => openHostStackRoute(hostId, automationsPageRoute(hostId, options)),
    [openHostStackRoute]
  )
}
