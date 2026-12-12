import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AcpRegistryCatalog } from '../../../../../../shared/agent-launch/custom-acp/acp-registry-agent-catalog'
import type { CustomAcpAgentHealth } from '../../../../../../shared/agent-launch/custom-acp/custom-acp-agent-health'
import { AcpRegistryCatalogSetting } from './AcpRegistryCatalogSetting'

const CATALOG: AcpRegistryCatalog = {
  hostTarget: 'linux-x86_64',
  agents: [
    {
      id: 'example-coder',
      name: 'Example Coder',
      version: '2.4.0',
      description: 'A coding agent that plans, edits and runs tests in your workspace.',
      repository: 'https://github.com/example/example-coder',
      authors: ['Example Labs'],
      platforms: ['darwin-aarch64', 'linux-x86_64', 'windows-x86_64'],
      host: 'installable',
      installed: { agent: 'custom-acp-reg-example-coder', version: '2.3.1' },
      operation: null
    },
    {
      id: 'sample-pilot',
      name: 'Sample Pilot',
      version: '0.9.2',
      description: 'Pairs on reviews and refactors over ACP.',
      website: 'https://sample-pilot.example.org',
      authors: ['Sample Team'],
      platforms: ['darwin-aarch64', 'darwin-x86_64', 'linux-x86_64', 'linux-aarch64'],
      host: 'installable',
      installed: { agent: 'custom-acp-reg-sample-pilot', version: '0.9.2' },
      operation: null
    },
    {
      id: 'demo-agent',
      name: 'Demo Agent',
      version: '1.0.0',
      description: 'A small demonstration agent.',
      repository: 'https://github.com/example/demo-agent',
      platforms: ['linux-x86_64', 'darwin-aarch64'],
      host: 'installable',
      installed: null,
      operation: {
        id: 'op-1',
        kind: 'install',
        phase: 'downloading',
        downloadedBytes: 42,
        totalBytes: 100
      }
    },
    {
      id: 'mock-assistant',
      name: 'Mock Assistant',
      version: '3.1.0',
      description: 'Answers questions about your codebase.',
      authors: ['Mock Co'],
      platforms: ['linux-x86_64', 'windows-x86_64'],
      host: 'installable',
      installed: null,
      operation: null
    },
    {
      id: 'package-only',
      name: 'Package Only',
      version: '0.3.0',
      description: 'Ships as an npm package.',
      platforms: ['npx'],
      host: 'package-runner',
      installed: null,
      operation: null
    },
    {
      id: 'mac-only',
      name: 'Mac Only',
      version: '5.0.0',
      platforms: ['darwin-aarch64'],
      host: 'no-build',
      installed: null,
      operation: null
    }
  ]
}

const HEALTH: CustomAcpAgentHealth = {
  agent: 'custom-acp-reg-example-coder',
  checkedAt: Date.UTC(2026, 11, 12, 9, 30),
  spawned: true,
  initialized: true,
  agentInfo: { name: 'Example Coder', version: '2.3.1' },
  authMethods: [
    { id: 'browser', name: 'Sign in with browser', description: 'Opens your browser.' },
    {
      id: 'api-key',
      name: 'API key',
      terminal: { command: 'example-coder', args: ['login', '--api-key'], env: {} }
    }
  ],
  auth: 'needs-sign-in'
}

function mockRpc(): void {
  const call = window.api.runtime.call
  window.api.runtime.call = async (request) => {
    const result =
      request.method === 'acpRegistry.list'
        ? CATALOG
        : request.method === 'customAcpAgent.health'
          ? { health: HEALTH }
          : undefined
    return result === undefined
      ? call(request)
      : { id: 'fixture', ok: true, _meta: { runtimeId: 'fixture' }, result }
  }
}

const openCatalog = async (frame: HTMLElement): Promise<void> => {
  const browse = [...frame.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Browse ACP registry')
  )
  browse?.click()
  await new Promise((resolve) => setTimeout(resolve, 200))
}

export const catalog = defineFixture({
  width: 760,
  setup: mockRpc,
  interact: openCatalog,
  render: () => <AcpRegistryCatalogSetting target={{ kind: 'local' }} />
})

export const health = defineFixture({
  width: 760,
  setup: mockRpc,
  interact: async (frame) => {
    await openCatalog(frame)
    const healthButton = [...frame.querySelectorAll('button')].find(
      (button) => button.textContent === 'Health'
    )
    healthButton?.click()
    await new Promise((resolve) => setTimeout(resolve, 200))
  },
  render: () => <AcpRegistryCatalogSetting target={{ kind: 'local' }} />
})
