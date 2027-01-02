// Project picker errors quote a long GitHub Enterprise host with no hyphens to break at.
import type { GhAuthDiagnostic } from '#shared/github/accounts/auth-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ProjectPickerError } from './ProjectPickerPanels'

const LONG_HOST = 'githubenterprise.internalengineering.examplecorporation.com'

// Keep the diagnosis in the "host signed out" branch so the summary names the long host.
const signedOutDiagnostic: GhAuthDiagnostic = {
  ghAvailable: true,
  activeAccount: null,
  accounts: [],
  envTokenInProcess: null,
  missingScopes: [],
  requiredScopes: [],
  hasKeyringFallback: false,
  requiredHost: LONG_HOST,
  requiredHostAuthenticated: false
}

export const authErrorLongHost = defineFixture({
  width: 360,
  setup: () => {
    window.api.gh.diagnoseAuth = async () => signedOutDiagnostic
  },
  render: () => (
    <ProjectPickerError
      error={{
        type: 'auth_required',
        message: `Sign in to GitHub to load project tasks. Run \`gh auth login --hostname ${LONG_HOST}\`.`
      }}
      host={LONG_HOST}
      sourceTarget={{ kind: 'local' }}
    />
  )
})
