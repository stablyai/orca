import { describe, expect, it } from 'vitest'
import { orcaCloudAgentAccountsParts } from './settings-orca-cloud-agent-accounts-sections'
import type { SettingsRenderContext } from './settings-render-context'

function context(model: { showDesktopOnlySettings: boolean; orcaCloudApiAvailable: boolean }) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the parts read only these two model flags.
  return { model } as unknown as SettingsRenderContext
}

describe('Agent accounts: Orca Cloud parts', () => {
  it('adds Hosts, then Orca Cloud sign-ins (they were their own Orca Cloud page)', () => {
    const parts = orcaCloudAgentAccountsParts(
      context({ showDesktopOnlySettings: true, orcaCloudApiAvailable: true })
    )
    expect(parts.map((part) => part.id)).toEqual(['accounts-hosts', 'accounts-orca-cloud'])
    expect(parts[1]?.title).toBe('Orca Cloud')
  })

  it('adds nothing without an Orca Cloud control plane or outside the desktop', () => {
    expect(
      orcaCloudAgentAccountsParts(
        context({ showDesktopOnlySettings: true, orcaCloudApiAvailable: false })
      )
    ).toEqual([])
    expect(
      orcaCloudAgentAccountsParts(
        context({ showDesktopOnlySettings: false, orcaCloudApiAvailable: true })
      )
    ).toEqual([])
  })
})
