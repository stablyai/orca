import { describe, expect, it } from 'vitest'
import { MCP_SERVERS_ORCA_CLOUD_ANCHOR } from '../orca-cloud/orca-cloud-settings-anchors'
import { mcpServerSubPageFromNavigation } from '../mcp-servers/mcp-server-sub-page'
import {
  resolveCloudMcpTarget,
  resolveCloudSettingsNavigationTarget
} from './settings-page-cloud-navigation'

describe('old Orca Cloud › MCP servers links', () => {
  it('land on the Orca Cloud part of Settings › MCP servers', () => {
    const moved = { pane: 'mcp-servers', sectionId: MCP_SERVERS_ORCA_CLOUD_ANCHOR }
    expect(resolveCloudMcpTarget({ pane: 'cloud-mcp' })).toEqual(moved)
    // Every build: the old page is gone even where the Orca Cloud group is.
    expect(resolveCloudSettingsNavigationTarget({ pane: 'cloud-mcp' }, true)).toEqual(moved)
    expect(resolveCloudSettingsNavigationTarget({ pane: 'cloud-mcp' }, false)).toEqual(moved)
    expect(resolveCloudMcpTarget({ pane: 'mcp-servers', sectionId: 'srv-1' })).toEqual({
      pane: 'mcp-servers',
      sectionId: 'srv-1'
    })
  })

  it('open the list, not a server page named after the anchor', () => {
    const local = { kind: 'local' } as const
    expect(
      mcpServerSubPageFromNavigation({ sectionId: MCP_SERVERS_ORCA_CLOUD_ANCHOR }, local)
    ).toBeNull()
    expect(mcpServerSubPageFromNavigation({ sectionId: 'srv-1' }, local)?.id).toBe('srv-1')
  })
})

describe('old Orca Cloud › Skills, agents & memory links', () => {
  it('land on the Orca Cloud part of Settings › Skills', () => {
    expect(resolveCloudSettingsNavigationTarget({ pane: 'cloud-skills' }, true)).toEqual({
      pane: 'share-skills',
      sectionId: 'share-skills-orca-cloud'
    })
  })
})
