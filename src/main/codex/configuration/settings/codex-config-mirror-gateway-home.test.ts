import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import { isCredentialGatewayCodexHome } from '../homes/codex-credential-gateway-home'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'

const GATEWAY_HOME = ['worker-account-grants', 'peers', 'p', 'codex-credential-gateway', 'home']
let root = ''
const previousEnvironment = hasAppEnvironment() ? getAppEnvironment() : null
afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
  if (previousEnvironment) {
    setAppEnvironment(previousEnvironment)
  }
})

it("never mirrors the host's ~/.codex over a credential gateway home's config", () => {
  root = mkdtempSync(join(tmpdir(), 'gw-'))
  const userData = join(root, 'userData')
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => root,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const systemHomePath = join(root, 'system')
  const runtimeHomePath = join(userData, ...GATEWAY_HOME)
  mkdirSync(systemHomePath, { recursive: true })
  mkdirSync(runtimeHomePath, { recursive: true })
  writeFileSync(join(systemHomePath, 'config.toml'), 'model_provider = "openai"\nmodel = "x"\n')
  const gateway = 'model_provider = "orca-credential-gateway"\n'
  writeFileSync(join(runtimeHomePath, 'config.toml'), gateway)

  expect(syncSystemConfigIntoManagedCodexHome({ runtimeHomePath, systemHomePath })).toBe(true)
  const config = readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')
  expect(config.startsWith(gateway)).toBe(true)
  expect(config).not.toContain('model = "x"')
})

it('only treats homes under userData as credential gateway homes', () => {
  expect(isCredentialGatewayCodexHome(`/u/${GATEWAY_HOME.join('/')}`, '/u', 'linux')).toBe(true)
  expect(isCredentialGatewayCodexHome(`/x/${GATEWAY_HOME.join('/')}`, '/u', 'linux')).toBe(false)
  expect(isCredentialGatewayCodexHome(`/u/x/${GATEWAY_HOME.join('/')}`, '/u', 'linux')).toBe(false)
  expect(
    isCredentialGatewayCodexHome(
      `/u/${GATEWAY_HOME.join('/')}/../../../../../../x/home`,
      '/u',
      'linux'
    )
  ).toBe(false)
  expect(isCredentialGatewayCodexHome(`/u/${GATEWAY_HOME.join('/')}`, null, 'linux')).toBe(false)
  expect(
    isCredentialGatewayCodexHome(
      `C:\\Users\\A\\AppData\\Roaming\\Orca\\${GATEWAY_HOME.join('\\')}`,
      'c:\\users\\a\\appdata\\roaming\\orca',
      'win32'
    )
  ).toBe(true)
  expect(isCredentialGatewayCodexHome(`/U/${GATEWAY_HOME.join('/')}`, '/u', 'linux')).toBe(false)
})
