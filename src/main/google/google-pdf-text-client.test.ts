import { describe, expect, it } from 'vitest'
import { characterMapsUrlForLayout } from './google-pdf-text-client'

describe('characterMapsUrlForLayout', () => {
  it('uses sibling CMaps for packaged orcad and renderer CMaps for Electron', () => {
    expect(
      characterMapsUrlForLayout({
        isPackaged: true,
        resourcesPath: undefined,
        moduleDir: '/opt/orca'
      })
    ).toBe('/opt/orca/cmaps/')
    expect(
      characterMapsUrlForLayout({
        isPackaged: true,
        resourcesPath: '/opt/orca/resources',
        moduleDir: '/opt/orca/resources/app.asar/out/main'
      })
    ).toBe('/opt/orca/resources/app.asar/out/renderer/cmaps/')
  })
})
