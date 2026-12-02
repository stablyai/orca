// Shared stubs for connector-setup.fixture.tsx: bots, host fakes and the dialogs as Add connector opens them.
import { withBotConnectorRuntime } from '@/lib/bot-connector-host-calls.test-fixture'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { cancelConnectorConnect } from '@/lib/connector-connect-state'
import type { Bot } from '../../../../shared/bot-types'
import type { ConnectorLinearWorkspace } from '../../../../shared/connector-bot-linear-contract'
import type { ConnectorGitHubInstallation } from '../../../../shared/connector-bot-github-contract'
import {
  openGitHubInstall,
  resetGitHubInstallForTests,
  useGitHubInstallRecord
} from '@/lib/bot-github-install-record'
import { BotGitHubSetupDialog } from './github/BotGitHubSetupDialog'
import { BotLinearSetupDialog } from './linear/BotLinearSetupDialog'

export const triage: Bot = {
  id: 'bot-triage',
  name: 'Triage bot',
  hostId: 'local',
  folder: 'triage',
  folderWorkspaceId: 'fw-triage',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

export const acme = { workspaceId: 'org-acme', workspaceName: 'Acme', urlKey: 'acme' }
// Bots already answering in Acme and on GitHub, so "Not you?" has something to confirm.
export const scout: Bot = {
  ...triage,
  id: 'bot-scout',
  name: 'Scout',
  folder: 'scout',
  linearWorkspaces: [acme],
  github: {}
}

export function linearWorkspace(
  fields: Partial<ConnectorLinearWorkspace>
): ConnectorLinearWorkspace {
  return {
    workspaceId: acme.workspaceId,
    name: acme.workspaceName,
    urlKey: acme.urlKey,
    installed: true,
    userId: 'L-dana',
    userName: 'Dana Lee',
    defaultBotId: null,
    ...fields
  }
}

export const orcaBotTest: ConnectorGitHubInstallation = {
  installationId: '1',
  accountLogin: 'dana',
  repositories: [{ fullName: 'dana/orca-bot-test' }]
}

export const notAnswered = async (): Promise<{ ok: false; error: string }> => ({
  ok: false,
  error: 'fixture'
})
// A browser trip that never comes back: the fixture shows the dialog, not the browser.
const neverReturns = (): Promise<never> => new Promise(() => {})

export function stubConnectors(
  linear: ConnectorLinearWorkspace[],
  installations: ConnectorGitHubInstallation[],
  login = 'dana'
): Record<string, unknown> {
  publishBots([triage, scout])
  // The Linear host fake, so a fixture can change one of its answers.
  const linearFake: Record<string, unknown> = {
    state: async () => ({
      ok: true,
      value: { installUrl: 'https://connector.example/linear/install', workspaces: linear }
    }),
    members: notAnswered,
    connect: neverReturns,
    cancelConnect: async () => undefined,
    unlink: neverReturns,
    redeem: neverReturns
  }
  Reflect.set(window.api, 'botLinear', linearFake)
  Reflect.set(window.api, 'botGitHub', {
    state: async () => ({
      ok: true,
      value: {
        installUrl: 'https://github.com/apps/orca-ide/installations/new',
        account: { userId: '42', login },
        installations,
        defaultBotId: null
      }
    }),
    users: notAnswered,
    connect: neverReturns,
    cancelConnect: async () => undefined,
    unlink: neverReturns
  })
  // The page stays warm between fixtures: a trip an earlier one started must not show here.
  withBotConnectorRuntime(window.api)

  cancelConnectorConnect('local', 'linear')
  cancelConnectorConnect('local', 'github')
  return linearFake
}

export async function clickWhenShown(name: string): Promise<void> {
  for (let tries = 0; tries < 50; tries++) {
    const button = [...document.querySelectorAll('button')].find(
      (candidate) => candidate.textContent?.trim() === name
    )
    if (button) {
      button.click()
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** The dialog at its narrowest (340px). It is fixed to the page, not the fixture frame, so the width is
 *  pinned on the dialog itself. */
export async function atNarrowestDialog(): Promise<void> {
  for (let tries = 0; tries < 50; tries++) {
    const dialog = document.querySelector<HTMLElement>('[data-slot=dialog-content]')
    if (dialog) {
      dialog.style.maxWidth = '340px'
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

export const linearDialog = (bot: Bot = triage): React.JSX.Element => (
  <ConfirmationDialogProvider>
    <BotLinearSetupDialog bot={bot} open onOpenChange={() => {}} />
  </ConfirmationDialogProvider>
)
/** GitHub's setup dialog as Add connector opens it: from the saved setup record. */
export function GitHubSetup({ bot }: { bot: Bot }): React.JSX.Element | null {
  const record = useGitHubInstallRecord()
  return record ? (
    <ConfirmationDialogProvider>
      <BotGitHubSetupDialog bot={bot} record={record} />
    </ConfirmationDialogProvider>
  ) : null
}
export function openGitHubSetup(bot: Bot): void {
  resetGitHubInstallForTests()
  openGitHubInstall(bot)
}
export const gitHubDialog = (): React.JSX.Element => <GitHubSetup bot={triage} />
