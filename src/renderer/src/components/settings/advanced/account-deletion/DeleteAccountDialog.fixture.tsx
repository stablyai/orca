import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../../../../../shared/orca-profiles/account-deletion'
import type { OrcaProfileAuthStatus } from '../../../../../../shared/orca-profiles/orca-profiles'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { OrcaUninstallPanel } from '../uninstall/OrcaUninstallSection'
import type { OrcaUninstallModel } from '../uninstall/use-orca-uninstall'
import { DeleteAccountDialog } from './DeleteAccountDialog'
import { DeleteAccountSection } from './DeleteAccountSection'

const EMAIL = 'jane@example.com'

const CONNECTED_AUTH_STATUS: OrcaProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'connected',
  persistence: 'encrypted',
  cloud: {
    cloudProfileId: 'prof_1',
    userId: 'usr_1',
    email: EMAIL,
    displayName: 'Jane Cooper',
    linkedAt: 1_700_000_000_000
  },
  capabilities: {
    flags: { 'account.selfDelete': true },
    refreshedAt: 1_700_000_000_000,
    consoleOrigin: 'https://console.onorca.dev'
  }
}

const READY_PREVIEW: AccountDeletionPreviewResult = {
  status: 'ok',
  preview: {
    email: EMAIL,
    blocked: false,
    blockerReason: null,
    teams: [],
    deletes: {
      sharedArtifacts: 12,
      personalSkillsAndBots: 4,
      botCloudConnections: true,
      relayPairings: true,
      cloudLoginsAndSettings: true
    }
  }
}

const noop = (): void => {}

const UNINSTALL_PREVIEW_MODEL: OrcaUninstallModel = {
  plan: {
    installKind: 'mac-app',
    agents: [
      {
        agent: 'claude',
        paths: [{ path: '~/.claude/settings.json', orcaData: null }],
        state: 'present',
        detail: null
      }
    ],
    cliCommand: {
      commandName: 'orca',
      location: '/usr/local/bin/orca',
      state: 'present',
      detail: null
    },
    backgroundService: null,
    hookScripts: null,
    hosts: [],
    terminalDaemon: {
      location: '~/Library/Application Support/orca/daemon',
      state: 'present',
      detail: null
    },
    otherOrcaBuildName: null,
    appPath: '/Applications/Orca.app',
    removeAppCommand: null
  },
  loadFailed: false,
  phase: 'idle',
  runningStep: null,
  retrying: new Set(),
  start: noop,
  retry: noop,
  reload: noop,
  finish: noop
}

function stubAccountDeletionApi(
  preview: () => Promise<AccountDeletionPreviewResult>,
  start?: () => Promise<AccountDeletionStartResult>
): void {
  window.api.orcaProfiles.accountDeletionPreview = preview
  if (start) {
    window.api.orcaProfiles.accountDeletionStart = start
  }
}

async function typeEmailInDialog(value: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 60))
  const input = document.querySelector<HTMLInputElement>('#orca-delete-account-form input')
  if (!input) {
    return
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await new Promise((resolve) => setTimeout(resolve, 40))
}

async function submitDeleteInDialog(): Promise<void> {
  await typeEmailInDialog(EMAIL)
  const submit = document.querySelector<HTMLButtonElement>('button[type="submit"]')
  submit?.click()
  await new Promise((resolve) => setTimeout(resolve, 60))
}

export const advancedSection = defineFixture({
  width: 760,
  store: { orcaProfileAuthStatus: CONNECTED_AUTH_STATUS },
  render: () => (
    <div className="settings-view-shell space-y-8 bg-background p-8 text-foreground">
      <SettingsGroup title="Uninstall">
        <OrcaUninstallPanel model={UNINSTALL_PREVIEW_MODEL} />
      </SettingsGroup>
      <SettingsGroup title="Orca account">
        <DeleteAccountSection />
      </SettingsGroup>
    </div>
  )
})

export const checking = defineFixture({
  width: 640,
  store: { orcaProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(() => new Promise<AccountDeletionPreviewResult>(() => {}))
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />
})

export const teamBlockerMember = defineFixture({
  width: 640,
  store: { orcaProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(async () => ({
      status: 'ok',
      preview: {
        email: EMAIL,
        blocked: true,
        blockerReason: 'team',
        teams: [{ name: 'Acme', role: 'member' }],
        deletes: {
          sharedArtifacts: 0,
          personalSkillsAndBots: 0,
          botCloudConnections: false,
          relayPairings: false,
          cloudLoginsAndSettings: false
        }
      }
    }))
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />
})

export const teamBlockerOwner = defineFixture({
  width: 640,
  store: { orcaProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(async () => ({
      status: 'ok',
      preview: {
        email: EMAIL,
        blocked: true,
        blockerReason: 'team',
        teams: [{ name: 'Acme', role: 'owner' }],
        deletes: {
          sharedArtifacts: 0,
          personalSkillsAndBots: 0,
          botCloudConnections: false,
          relayPairings: false,
          cloudLoginsAndSettings: false
        }
      }
    }))
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />
})

export const manualReviewBlocker = defineFixture({
  width: 640,
  store: { orcaProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(async () => ({
      status: 'ok',
      preview: {
        email: EMAIL,
        blocked: true,
        blockerReason: 'catch_all',
        teams: [],
        deletes: {
          sharedArtifacts: 0,
          personalSkillsAndBots: 0,
          botCloudConnections: false,
          relayPairings: false,
          cloudLoginsAndSettings: false
        }
      }
    }))
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />
})

export const confirmEmpty = defineFixture({
  width: 640,
  store: { orcaProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(async () => READY_PREVIEW)
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />
})

export const confirmTyped = defineFixture({
  width: 640,
  store: { orcaProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(async () => READY_PREVIEW)
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />,
  interact: () => typeEmailInDialog(EMAIL)
})

export const errorBeforeFreeze = defineFixture({
  width: 640,
  store: { orcaProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(
      async () => READY_PREVIEW,
      async () => ({ status: 'failed', error: 'upstream_error', errorCode: 'upstream_error' })
    )
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />,
  interact: submitDeleteInDialog
})

export const errorAfterFreeze = defineFixture({
  width: 640,
  store: { orcaProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(
      async () => READY_PREVIEW,
      async () => ({ status: 'started_with_problem' })
    )
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />,
  interact: submitDeleteInDialog
})

export const unknownOutcome = defineFixture({
  width: 640,
  store: { orcaProfileAuthStatus: CONNECTED_AUTH_STATUS },
  setup: () => {
    stubAccountDeletionApi(
      async () => READY_PREVIEW,
      async () => ({ status: 'failed', error: 'network_timeout', errorCode: 'unknown_outcome' })
    )
  },
  render: () => <DeleteAccountDialog open onOpenChange={noop} />,
  interact: submitDeleteInDialog
})
