import { expect, it } from 'vitest'
import { getSetupEnvVars } from './setup-hook-env-vars'

it('exposes Superset root, workspace path and name to imported setup scripts', () => {
  const env = getSetupEnvVars({ path: '/repo', kind: 'git' }, '/repo-wt/feature')
  expect(env.SUPERSET_ROOT_PATH).toBe('/repo')
  expect(env.SUPERSET_WORKSPACE_PATH).toBe('/repo-wt/feature')
  expect(env.SUPERSET_WORKSPACE_NAME).toBe('feature')
})
