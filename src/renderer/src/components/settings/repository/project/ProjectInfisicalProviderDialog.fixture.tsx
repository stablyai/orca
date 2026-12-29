import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ProjectInfisicalProviderDialog } from './ProjectInfisicalProviderDialog'
import { ProjectSecretBindingDialog } from './ProjectSecretBindingDialog'

const config = {
  enabled: true,
  infisicalProjectId: 'demo-platform',
  environment: 'development',
  path: '/services/backend'
}

export const connector = defineFixture({
  width: 360,
  render: () => (
    <ProjectInfisicalProviderDialog
      initialConfig={config}
      onOpenChange={() => {}}
      onSave={async () => {}}
      onDisconnect={async () => {}}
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
