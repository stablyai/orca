// Review: the relay serves a relayed WSL host page's answers and staged files on this desktop only
// through these two hooks of its hosts; each must reach what it names.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { writeWslHostDeployment } from '../../../../shared/remote-runtime/host-store/wsl-host-deployment-store'

const mocks = vi.hoisted(() => ({
  root: '',
  state: 'ready',
  holds: vi.fn((method: string, id: string) => method === 'browser.readPrintPdf' && id === 'held')
}))

vi.mock('../catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => mocks.root
}))
vi.mock('../../../browser/guest-lifecycle/prompts/browser-page-answer-holders', () => ({
  holdsBrowserPageAnswer: mocks.holds
}))
vi.mock('../../../wsl/host-lifecycle/wsl-host-service-instance', async (actual) => ({
  ...(await actual<object>()),
  getWslHostService: () => ({
    getStatuses: () => [{ environmentId: 'wsl-host-env', distro: 'Ubuntu', state: mocks.state }]
  })
}))

import { createRuntimeEnvironmentMobileRelayHosts } from './runtime-environment-mobile-relay-hosts'

const STAGED = '/home/me/src/projW/.orca/drops/a.txt'
const platform = process.platform

beforeEach(() => {
  mocks.root = mkdtempSync(join(tmpdir(), 'relay-hosts-answers-'))
  mocks.state = 'ready'
  writeWslHostDeployment(mocks.root, 'wsl-host-env', {
    kind: 'wsl',
    distro: 'Ubuntu',
    localPort: 41000,
    remotePort: 6768,
    environmentId: 'wsl-host-env',
    createdAt: 1
  })
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
})

it("asks this desktop's answer registries whether it holds what an answer names", () => {
  const hosts = createRuntimeEnvironmentMobileRelayHosts()
  expect(hosts.holdsPageAnswer?.('browser.readPrintPdf', 'held')).toBe(true)
  expect(hosts.holdsPageAnswer?.('browser.readPrintPdf', 'elsewhere')).toBe(false)
})

it("opens a ready WSL host's staged files through its share, and refuses while it isn't ready", () => {
  const hosts = createRuntimeEnvironmentMobileRelayHosts()
  expect(hosts.localStagedFilePaths?.('wsl-host-env', [STAGED])).toEqual({
    files: ['\\\\wsl.localhost\\Ubuntu\\home\\me\\src\\projW\\.orca\\drops\\a.txt']
  })
  mocks.state = 'distro-stopped'
  expect(hosts.localStagedFilePaths?.('wsl-host-env', [STAGED])).toEqual({
    refused: { code: 'remote_runtime_unavailable', message: expect.any(String) }
  })
})
