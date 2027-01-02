import { pluginTrust } from '@/store/plugins/installation/plugin-access-profile'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { PluginInstallConsent } from './PluginInstallConsent'

function renderChatApp(): React.JSX.Element {
  return (
    <PluginInstallConsent
      trust={pluginTrust({ execution: 'trusted-worker', points: new Set(['chatApps']) })}
      capabilities={[{ kind: 'storage:own', description: 'storage:own' }]}
      shortcuts={[]}
      linkRoutes={[]}
      installed={null}
      official={false}
      publisher="acme"
      changed={false}
    />
  )
}

export const chatApp = defineFixture({ width: 760, render: renderChatApp })

export const chatAppNarrow = defineFixture({ width: 390, render: renderChatApp })
