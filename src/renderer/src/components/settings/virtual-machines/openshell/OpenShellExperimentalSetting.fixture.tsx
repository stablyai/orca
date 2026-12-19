import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { OpenShellAccessRequestList } from '../../../../../../shared/remote-runtime/openshell/openshell-access-requests'
import type { OpenShellSettings } from '../../../../../../shared/remote-runtime/openshell/openshell-recipe'
import type { OpenShellSetupStatus } from '../../../../../../shared/remote-runtime/openshell/openshell-setup-status'
import { OpenShellExperimentalSetting } from './OpenShellExperimentalSetting'

const gateways = [
  { name: 'openshell', endpoint: 'https://127.0.0.1:8443', active: true },
  { name: 'lab-gpu', endpoint: 'https://gpu.lab.example:8443', active: false }
]

const ready: OpenShellSetupStatus = {
  cli: { path: '/usr/local/bin/openshell', version: '0.1.9' },
  gateways,
  gateway: {
    gateway: 'openshell',
    server: 'https://127.0.0.1:8443',
    connected: true,
    version: '0.1.9'
  },
  error: null
}

const pending: OpenShellAccessRequestList = {
  hasSandboxes: true,
  errors: [],
  requests: [
    {
      runtimeId: 'fixture-runtime',
      sandboxName: 'orca-3f9a1c2b7d4e',
      workspaceName: 'fix-login-redirect',
      rules: [
        {
          chunkId: 'c0ffee01-0000-4000-8000-000000000001',
          status: 'pending',
          rule: 'allow_registry_npmjs_org_443',
          endpoints: 'registry.npmjs.org:443 [L4]',
          binaries: '/usr/local/bin/node',
          rationale: 'npm install was blocked while resolving dependencies.',
          findings: []
        },
        {
          chunkId: 'c0ffee01-0000-4000-8000-000000000002',
          status: 'pending',
          rule: 'allow_github_com_443',
          endpoints: 'github.com:443 [L4]',
          binaries: '/usr/bin/git',
          rationale: 'git fetch origin was blocked.',
          findings: ['Grants write-capable access to a code host.']
        }
      ]
    }
  ]
}

const noRequests: OpenShellAccessRequestList = { hasSandboxes: true, errors: [], requests: [] }

function setupWith(status: OpenShellSetupStatus, list: OpenShellAccessRequestList): () => void {
  return () => {
    Object.assign(window.api, {
      ephemeralVm: {
        ...window.api.ephemeralVm,
        checkOpenShellSetup: async () => status,
        listOpenShellAccessRequests: async () => list,
        decideOpenShellAccessRequest: async () => ({ ok: true }),
        onRuntimesChanged: () => () => {}
      }
    })
  }
}

function render(openShell: Partial<OpenShellSettings>): () => React.JSX.Element {
  const settings = {
    ...getDefaultSettings('/tmp'),
    openShell: {
      enabled: true,
      image: '',
      gateway: '',
      policyPath: '',
      providers: '',
      ...openShell
    }
  }
  return () => <OpenShellExperimentalSetting settings={settings} updateSettings={() => {}} />
}

export const off = defineFixture({
  width: 760,
  setup: setupWith(ready, noRequests),
  render: render({ enabled: false })
})

export const withAccessRequests = defineFixture({
  width: 760,
  setup: setupWith(ready, pending),
  render: render({ providers: 'claude-code github' })
})

export const cliMissing = defineFixture({
  width: 760,
  setup: setupWith({ cli: null, gateways: [], gateway: null, error: null }, noRequests),
  render: render({})
})

export const gatewayDisconnected = defineFixture({
  width: 760,
  setup: setupWith(
    {
      ...ready,
      gateway: { ...ready.gateway!, connected: false },
      error: 'connection refused (127.0.0.1:8443)'
    },
    noRequests
  ),
  render: render({})
})
