import { useMemo } from 'react'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { ProspectiveWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { useAgentMenuLaunchFacts } from '@/lib/agent-session/launch/routing/agent-menu-launch-facts'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'

/** Agents switched off on the host the workspace will run on. */
export function useDisabledAgents(
  workspace: ProspectiveWorkspace,
  desktopSettings: GlobalSettings | null
): TuiAgent[] {
  const hostFacts = useAgentMenuLaunchFacts(workspace)
  const { settings } = useHostAgentMenuSettings(hostFacts, desktopSettings, true, false)

  // Settings IPC clones arrays, so key on the content, not the array.
  const disabledKey = (settings?.disabledTuiAgents ?? []).join('\0')
  return useMemo(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: joined from these agent ids above.
    () => (disabledKey ? (disabledKey.split('\0') as TuiAgent[]) : []),
    [disabledKey]
  )
}
