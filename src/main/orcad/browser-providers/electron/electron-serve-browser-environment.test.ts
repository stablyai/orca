import { afterEach, expect, it } from 'vitest'
import { electronServeEnvironment } from './electron-serve-browser-environment'

const ENV_KEYS = [
  'ORCA_SERVE_GPU',
  'ORCA_DISABLE_GPU',
  'ORCA_E2E_USER_DATA_DIR',
  'ORCA_USER_DATA',
  'ORCA_USER_DATA_PATH',
  'AGENT_BROWSER_PROVIDER'
] as const
const original = new Map(ENV_KEYS.map((key) => [key, process.env[key]]))

afterEach(() => {
  for (const [key, value] of original) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
})

it('forwards serve GPU environment to the Electron sidecar while stripping orcad profile overrides', () => {
  process.env.ORCA_SERVE_GPU = '1'
  process.env.ORCA_DISABLE_GPU = '0'
  process.env.ORCA_E2E_USER_DATA_DIR = '/tmp/e2e'
  process.env.ORCA_USER_DATA = '/tmp/orcad'
  process.env.ORCA_USER_DATA_PATH = '/tmp/orca'
  process.env.AGENT_BROWSER_PROVIDER = 'chromium'

  const environment = electronServeEnvironment('/tmp/sidecar')

  expect(environment.ORCA_SERVE_GPU).toBe('1')
  expect(environment.ORCA_DISABLE_GPU).toBe('0')
  expect(environment.ORCA_E2E_USER_DATA_DIR).toBe('/tmp/sidecar')
  expect(environment.ORCA_USER_DATA).toBeUndefined()
  expect(environment.ORCA_USER_DATA_PATH).toBeUndefined()
  expect(environment.AGENT_BROWSER_PROVIDER).toBeUndefined()
  expect(environment.ORCA_ORCAD_SIDECAR).toBe('1')
})
