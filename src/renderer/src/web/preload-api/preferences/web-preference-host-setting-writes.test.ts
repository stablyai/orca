import { expect, it } from 'vitest'
import { stripBrowserLocalRuntimeSettings } from './web-preference-normalization'

it("keeps a host reply's accepted-settings list out of what a paired browser stores", () => {
  const reply = { machineName: 'server', hostSettingWrites: ['branchPrefix', 'nestWorkspaces'] }
  expect(stripBrowserLocalRuntimeSettings(reply)).toEqual({ machineName: 'server' })
})
