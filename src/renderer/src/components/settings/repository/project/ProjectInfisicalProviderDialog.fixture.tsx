import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ProjectInfisicalProviderDialog } from './ProjectInfisicalProviderDialog'
import { ProjectSecretBindingDialog } from './ProjectSecretBindingDialog'
import { ProjectSecretRow } from './ProjectSecretRow'

const config = {
  enabled: true,
  infisicalProjectId: 'demo-platform',
  environment: 'development',
  path: '/services/backend'
}
const host = { id: 'runtime:demo', label: 'Demo execution host' }
const dialog = {
  hosts: [host],
  hostId: host.id,
  onHostChange: () => {},
  onOpenChange: () => {},
  onSave: async () => {},
  onDisconnect: async () => {}
}

export const cliSession = defineFixture({
  width: 560,
  render: () => (
    <ProjectInfisicalProviderDialog
      {...dialog}
      initialConfig={config}
      initialAuth={{ status: 'configured', selection: { mode: 'cli-session', profile: 'demo-eu' } }}
    />
  )
})

export const machineIdentity = defineFixture({
  width: 560,
  render: () => (
    <ProjectInfisicalProviderDialog
      {...dialog}
      initialConfig={config}
      initialAuth={{ status: 'legacy', selection: { mode: 'machine' } }}
    />
  )
})

export const expiredSession = defineFixture({
  width: 560,
  render: () => (
    <ProjectSecretRow
      name="DATABASE_URL"
      activeHostLabel={host.label}
      hasChecked
      isRemoteHost
      isYamlDeclared={false}
      connectors={{ infisical: config }}
      summary={{
        kind: 'infisical',
        infisicalReference: { secretKey: 'BACKEND_DATABASE_URL' },
        name: 'DATABASE_URL',
        updatedAt: 1
      }}
      readiness={{
        name: 'DATABASE_URL',
        providerKind: 'infisical',
        required: true,
        status: 'resolution-failed',
        error:
          'Could not verify the Infisical CLI session. Run infisical login for the selected profile on this host.'
      }}
      onEdit={() => {}}
      onClearValue={() => {}}
      onRemoveSecret={() => {}}
    />
  )
})

export const editBinding = defineFixture({
  width: 360,
  render: () => (
    <ProjectSecretBindingDialog
      open
      mode="edit"
      projectId="demo-orca-project"
      secretName="DATABASE_URL"
      hostLabel="Demo execution host"
      isRemoteHost={false}
      hasExistingBinding
      initialKind="infisical"
      initialInfisicalReference={{ secretKey: 'BACKEND_DATABASE_URL', environment: 'staging' }}
      connectors={{ infisical: config }}
      onOpenChange={() => {}}
      onSave={async () => {}}
      onRequestProviderSetup={() => {}}
    />
  )
})
