import { describe, expect, it } from 'vitest'
import { installedPluginTrust } from './plugin-access-profile'
import { pluginTrustWarnings } from './plugin-consent-copy'

const fallback = (_key: string, text: string): string => text

describe('installedPluginTrust', () => {
  it('warns about agent skills the list entry names before the manifest is read', () => {
    const trust = installedPluginTrust(
      {
        execution: 'declarative',
        hasWorker: false,
        panels: [],
        skills: [{ name: 'release-notes', detail: '' }]
      },
      null
    )
    expect(trust.skills).toBe(true)
    expect(pluginTrustWarnings(trust, fallback)).toContainEqual(
      expect.stringContaining('Gives your agents its skills')
    )
  })

  it('adds no skill warning when the list entry names no skills', () => {
    const trust = installedPluginTrust(
      { execution: 'declarative', hasWorker: false, panels: [] },
      null
    )
    expect(trust.skills).toBe(false)
  })
})
