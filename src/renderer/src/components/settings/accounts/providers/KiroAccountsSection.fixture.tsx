import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { LOCAL_USAGE_CREDENTIAL_HOST } from '../usage/usage-credential-host'
import { KiroAccountsSection } from './KiroAccountsSection'

const card = (
  <div className="bg-background p-6">
    <KiroAccountsSection host={LOCAL_USAGE_CREDENTIAL_HOST} hostNamed={false} />
  </div>
)

export const signedOut = defineFixture({
  width: 720,
  setup: () => {
    window.api.runtime.call = async () => ({
      id: 'fixture',
      ok: true,
      result: {
        state: 'signedOut',
        signInEnv: { KIRO_HOME: '/Users/example/.kiro' },
        program: '/Users/example/.local/bin/kiro-cli',
        prefixArgs: []
      },
      _meta: { runtimeId: 'local' }
    })
  },
  render: () => card
})

export const signedIn = defineFixture({
  width: 720,
  setup: () => {
    window.api.runtime.call = async () => ({
      id: 'fixture',
      ok: true,
      result: { state: 'signedIn', email: 'ada@example.com', loginMethod: 'Builder ID' },
      _meta: { runtimeId: 'local' }
    })
  },
  render: () => card
})
