import { expect, it } from 'vitest'
import {
  runtimeWorkspaceDirectorySettings,
  runtimeWorkspaceDirectorySettingUpdates,
  stripBrowserLocalRuntimeSettings
} from './web-preference-normalization'

it("keeps a host reply's accepted-settings list out of what a paired browser stores", () => {
  const reply = { machineName: 'server', hostSettingWrites: ['branchPrefix', 'nestWorkspaces'] }
  expect(stripBrowserLocalRuntimeSettings(reply)).toEqual({ machineName: 'server' })
})

it('extracts and forwards host workspace directory and nesting settings for paired browsers', () => {
  expect(
    runtimeWorkspaceDirectorySettings({
      workspaceDir: '/srv/orca/workspaces',
      nestWorkspaces: false
    })
  ).toEqual({
    workspaceDir: '/srv/orca/workspaces',
    nestWorkspaces: false
  })
  expect(runtimeWorkspaceDirectorySettings({ workspaceDir: '' })).toEqual({ workspaceDir: '' })
  expect(
    runtimeWorkspaceDirectorySettingUpdates({
      workspaceDir: '/srv/orca/next',
      nestWorkspaces: true
    })
  ).toEqual({
    workspaceDir: '/srv/orca/next',
    nestWorkspaces: true
  })
})
