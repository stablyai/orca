import { afterEach, expect, it } from 'vitest'
import {
  _resetHydrateShellPathCache,
  configureWindowsShellPathHydration
} from './hydrate-shell-path'
import {
  captureLoginShellEnvironment,
  loginShellEnvironmentRevision
} from './login-shell-environment'
import { cachedLoginShellVariable } from './login-shell-environment-cache'

const launchPath = process.env.PATH

afterEach(() => {
  process.env.PATH = launchPath
  _resetHydrateShellPathCache()
})

it('keeps the current default profile available at dispatch while evicting cold overrides', async () => {
  configureWindowsShellPathHydration('pwsh.exe', null, 'C:\\fallback-pin\\powershell.exe')
  let key = 'initial'
  const spawner = async () => ({ ORCA_PROBE: key })
  const override = (id: number, cachedOnly = false) =>
    captureLoginShellEnvironment({ shellOverride: `/bin/profile-${id}`, spawner, cachedOnly })

  await captureLoginShellEnvironment({ spawner })
  for (let id = 1; id <= 7; id++) {
    await override(id)
  }
  const revision = loginShellEnvironmentRevision()
  expect((await override(1, true)).status).toBe('captured')
  expect(loginShellEnvironmentRevision()).toBe(revision)
  await override(8)

  expect(cachedLoginShellVariable('ORCA_PROBE')).toBe('initial')
  expect((await override(1, true)).status).toBe('captured')
  expect((await override(2, true)).status).toBe('fallback')
  key = 'rotated'
  await captureLoginShellEnvironment({ spawner, startedAfter: Date.now() })
  expect(cachedLoginShellVariable('ORCA_PROBE')).toBe('rotated')
  key = ''
  await captureLoginShellEnvironment({ spawner, startedAfter: Date.now() })
  expect(cachedLoginShellVariable('ORCA_PROBE')).toBe('')
})
