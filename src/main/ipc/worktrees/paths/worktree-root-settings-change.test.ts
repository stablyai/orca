import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { didLocalWorktreeRootsChange } from './worktree-root-settings-change'

// The base-directory watcher only follows this computer's worktree root when this says it moved.
it.each<[string, GlobalSettings['hostSettingOverrides'], boolean]>([
  ["this computer's directory", { local: { defaultWorktreeLocation: '/work' } }, true],
  ["this computer's label", { local: { displayLabel: 'Mini' } }, false],
  ["another host's directory", { 'ssh:mini': { defaultWorktreeLocation: '/srv' } }, false]
])('tells whether changing %s moves local roots', (_label, hostSettingOverrides, moved) => {
  const before = getDefaultSettings('/home/me')
  const updates = { hostSettingOverrides }
  expect(didLocalWorktreeRootsChange(updates, before, { ...before, ...updates })).toBe(moved)
  const removal = { hostSettingOverrides: undefined }
  expect(
    didLocalWorktreeRootsChange(removal, { ...before, ...updates }, { ...before, ...removal })
  ).toBe(moved)
})
