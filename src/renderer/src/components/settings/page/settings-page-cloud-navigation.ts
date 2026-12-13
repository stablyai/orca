import { useEffect } from 'react'
import { setSettingsActiveSection } from '../host-scope/settings-active-section'
import {
  resolveAccountBillingTarget,
  resolveCloudAgentSignInsTarget
} from '@/hooks/settings-navigation-orca-cloud-sections'
import type { SettingsNavTarget } from '../navigation/settings-navigation-types'
import {
  MCP_SERVERS_ORCA_CLOUD_ANCHOR,
  SKILLS_ORCA_CLOUD_PART
} from '../orca-cloud/orca-cloud-settings-anchors'

/** Publishes the open section to chrome outside the section content (the header's Host switcher). */
export function usePublishSettingsActiveSection(activeSectionId: string): void {
  useEffect(() => {
    setSettingsActiveSection(activeSectionId)
    return () => setSettingsActiveSection(null)
  }, [activeSectionId])
}

/**
 * Orca Cloud › MCP servers became the Orca Cloud part of Settings › MCP servers. Always, not only in
 * Orca Cloud builds: the old pane id has no page anywhere now.
 */
export function resolveCloudMcpTarget<T extends { pane: SettingsNavTarget; sectionId?: string }>(
  target: T
): T {
  return target.pane === 'cloud-mcp'
    ? { ...target, pane: 'mcp-servers', sectionId: MCP_SERVERS_ORCA_CLOUD_ANCHOR }
    : target.pane === 'cloud-skills'
      ? // Orca Cloud › Skills, agents & memory is the Orca Cloud part of Settings › Skills.
        { ...target, pane: 'share-skills', sectionId: SKILLS_ORCA_CLOUD_PART }
      : target
}

/** Where an old deep link lands in an Orca Cloud build: Plan & billing is part of Account + Billing,
 *  Agent accounts' Orca Cloud part is Cloud agent sign-ins, and Orca Cloud's MCP servers are a part
 *  of Settings › MCP servers. */
export function resolveCloudSettingsNavigationTarget<
  T extends { pane: SettingsNavTarget; sectionId?: string }
>(target: T, cloudSettingsAvailable: boolean): T {
  return resolveCloudAgentSignInsTarget(
    resolveAccountBillingTarget(resolveCloudMcpTarget(target), cloudSettingsAvailable)
  )
}
