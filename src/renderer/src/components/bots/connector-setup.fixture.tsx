import { defineFixture } from '../../component-fixtures/component-fixture'
import { withBotConnectorRuntime } from '@/lib/bot-connector-host-calls.test-fixture'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { stubBots } from '../../component-fixtures/fixture-bots'
import type { Bot } from '../../../../shared/bot-types'
import { BotLinearSetupDialog } from './linear/BotLinearSetupDialog'
import { BotSlackCard } from './slack/BotSlackCard'
import { BotSlackSetupDialog } from './slack/BotSlackSetupDialog'
import {
  GitHubSetup,
  acme,
  atNarrowestDialog,
  clickWhenShown,
  gitHubDialog,
  linearDialog,
  linearWorkspace,
  notAnswered,
  openGitHubSetup,
  orcaBotTest,
  scout,
  stubConnectors,
  triage
} from './connector-setup-stubs.test-fixture'

export const linearOneWorkspace = defineFixture({
  width: 1100,
  setup: () => stubConnectors([linearWorkspace({})], [orcaBotTest]),
  render: () => linearDialog()
})

export const linearTwoWorkspaces = defineFixture({
  width: 1100,
  setup: () =>
    stubConnectors(
      [
        linearWorkspace({}),
        linearWorkspace({ workspaceId: 'org-beta', name: 'Beta', urlKey: 'beta' })
      ],
      [orcaBotTest]
    ),
  render: () => linearDialog()
})

export const linearNotYou = defineFixture({
  width: 1100,
  setup: () => stubConnectors([linearWorkspace({})], [orcaBotTest]),
  render: () => linearDialog(),
  interact: () => clickWhenShown('Not you?')
})

const issueTriage: Bot = { ...triage, name: 'GitHub issue triage', folder: 'github-issue-triage' }

export const linearConnect = defineFixture({
  width: 1100,
  setup: () => stubConnectors([], [orcaBotTest]),
  render: () => linearDialog(issueTriage)
})

// Turned on just now: how to ask, ready to copy.
export const linearDone = defineFixture({
  width: 1100,
  setup: () => {
    stubConnectors([linearWorkspace({})], [orcaBotTest])
    publishBots([issueTriage])
    // Turn on saves the bot on its host, then reads the list again; answer both here.
    const on = { ...issueTriage, linearWorkspaces: [acme] }
    const call = window.api.runtime.call
    Reflect.set(window.api, 'runtime', {
      ...window.api.runtime,
      call: async (args: Parameters<typeof call>[0]) =>
        args.method === 'bots.update'
          ? { ok: true, result: { bot: on } }
          : args.method === 'bots.list'
            ? { ok: true, result: { bots: [on] } }
            : call(args)
    })
  },
  render: () => linearDialog(issueTriage),
  interact: () => clickWhenShown('Turn on')
})

export const gitHubOneInstall = defineFixture({
  width: 1100,
  setup: () => {
    stubConnectors([], [orcaBotTest])
    openGitHubSetup(triage)
  },
  render: gitHubDialog
})

export const gitHubTwoInstalls = defineFixture({
  width: 1100,
  setup: () => {
    stubConnectors(
      [],
      [orcaBotTest, { installationId: '2', accountLogin: 'acme-org', repositories: null }]
    )
    openGitHubSetup(triage)
  },
  render: gitHubDialog
})

const longScout: Bot = {
  ...scout,
  name: 'Orchestration builder for the whole engineering team',
  folder: 'orchestration-builder'
}

// Scout is already on GitHub: setup ends on the done screen.
export const gitHubDone = defineFixture({
  width: 1100,
  setup: () => {
    stubConnectors([], [orcaBotTest])
    openGitHubSetup(scout)
  },
  render: () => <GitHubSetup bot={scout} />
})

// A long bot name, handle and login: the title ends in an ellipsis on one line, the full name on
// hover; in the try-it sample the ask gives way before the handle.
export const gitHubDoneLongName = defineFixture({
  width: 1100,
  setup: () => {
    stubConnectors([], [orcaBotTest], 'dana-lee-from-the-platform-infrastructure-team')
    openGitHubSetup(longScout)
  },
  render: () => <GitHubSetup bot={longScout} />
})

export const gitHubNotYou = defineFixture({
  width: 1100,
  setup: () => {
    stubConnectors([], [orcaBotTest])
    openGitHubSetup(triage)
  },
  render: gitHubDialog,
  interact: () => clickWhenShown('Not you?')
})

// The bot in one Slack workspace, its card open on who can ask it.
const slackBot: Bot = {
  ...triage,
  slack: { appId: 'A1', teamId: 'T1' },
  members: [{ id: 'U-sam', name: 'Sam Lee' }]
}

export const slackInstalled = defineFixture({
  width: 1100,
  setup: () => {
    publishBots([slackBot])
    Reflect.set(window.api, 'botSlack', {
      state: async () => ({
        ok: true,
        value: {
          state: 'installed',
          teamId: 'T1',
          teamName: 'Acme',
          appId: 'A1',
          botUserId: 'UB',
          installerUserId: 'U-dana'
        }
      }),
      members: notAnswered
    })
  },
  render: () => (
    <ConfirmationDialogProvider>
      <BotSlackCard bot={slackBot} defaultOpen />
    </ConfirmationDialogProvider>
  )
})

// Shared with two people and Full access: the open setup the advice is for.
const openTriage: Bot = {
  ...triage,
  permissionMode: 'full-access',
  members: [
    { id: 'L-bea', name: 'Bea Park', source: 'linear', workspaceId: acme.workspaceId },
    { id: 'L-cy', name: 'Cy Ortiz', source: 'linear', workspaceId: acme.workspaceId }
  ]
}

export const linearOpenSetup = defineFixture({
  width: 1100,
  setup: () => {
    stubConnectors([linearWorkspace({})], [orcaBotTest])
    publishBots([openTriage, scout])
  },
  render: () => (
    <ConfirmationDialogProvider>
      <BotLinearSetupDialog bot={openTriage} open onOpenChange={() => {}} />
    </ConfirmationDialogProvider>
  )
})

// Already on in Acme, opened from its row: the dialog only edits who can ask.
export const linearAlreadyOn = defineFixture({
  width: 1100,
  setup: () => {
    stubConnectors([linearWorkspace({})], [orcaBotTest])
    publishBots([{ ...openTriage, permissionMode: 'ask', linearWorkspaces: [acme] }])
  },
  render: () => (
    <ConfirmationDialogProvider>
      <BotLinearSetupDialog
        bot={{ ...openTriage, permissionMode: 'ask', linearWorkspaces: [acme] }}
        workspaceId={acme.workspaceId}
        open
        onOpenChange={() => {}}
      />
    </ConfirmationDialogProvider>
  )
})

// Two people added: compact who-can-ask with its one-line warning.
const peopleBot: Bot = {
  ...triage,
  members: [
    { id: 'L-sam', name: 'Sam Lee', source: 'linear', workspaceId: acme.workspaceId },
    { id: 'L-priya', name: 'Priya Nair', source: 'linear', workspaceId: acme.workspaceId }
  ]
}

export const linearPeopleAdded = defineFixture({
  width: 1100,
  setup: () => {
    stubConnectors([linearWorkspace({})], [orcaBotTest])
    publishBots([peopleBot, scout])
  },
  render: () => linearDialog(peopleBot)
})

// Orca isn't installed in the Linear workspace yet: header line + Other workspace in footer left.
export const linearNeedsAdmin = defineFixture({
  width: 1100,
  setup: () => stubConnectors([linearWorkspace({ installed: false })], [orcaBotTest]),
  render: () => linearDialog()
})

const northwind = (fields: { installed?: boolean }) =>
  linearWorkspace({
    workspaceId: 'org-northwind',
    name: 'Northwind Global Engineering Platform',
    urlKey: 'northwind-global-eng',
    userName: 'Maximiliana Oyelaran-Whitfield',
    ...fields
  })

const longLinearBot: Bot = {
  ...triage,
  name: 'Release Coordinator',
  folder: 'release-coordinator',
  members: [
    {
      id: 'L-bart',
      name: 'Bartholomew Featherstonehaugh',
      source: 'linear',
      workspaceId: 'org-northwind'
    }
  ]
}

// The narrowest dialog (340px) with long bot, user, workspace and member names.
export const linearLongNamesNarrow = defineFixture({
  width: 1100,
  setup: () => {
    stubConnectors([northwind({})], [orcaBotTest])
    publishBots([longLinearBot, scout])
  },
  render: () => linearDialog(longLinearBot),
  interact: atNarrowestDialog
})

// Needs an admin, at the narrowest dialog with long names: the footer stays one row.
export const linearNeedsAdminNarrow = defineFixture({
  width: 1100,
  setup: () => {
    stubConnectors([northwind({ installed: false })], [orcaBotTest])
    publishBots([longLinearBot, scout])
  },
  render: () => linearDialog(longLinearBot),
  interact: atNarrowestDialog
})

// Linear's people search fails: the picker says so and offers Try again.
export const linearPickerFailed = defineFixture({
  width: 1100,
  setup: () => stubConnectors([linearWorkspace({})], [orcaBotTest]),
  render: () => linearDialog(),
  interact: async () => {
    await clickWhenShown('Add')
    for (let tries = 0; tries < 50 && !document.querySelector('[role="alert"]'); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
})

const people = async (): Promise<unknown> => ({
  ok: true,
  value: {
    members: [
      { id: 'L-bea', name: 'Bea Park', handle: 'bea' },
      { id: 'L-cy', name: 'Cy Ortiz', handle: 'cy' }
    ],
    complete: true
  }
})

// Adding someone still asks first, with the same reach the block lists.
export const linearConfirm = defineFixture({
  width: 1100,
  setup: () => {
    const linearFake = stubConnectors([linearWorkspace({})], [orcaBotTest])
    linearFake.members = people
  },
  render: () => linearDialog(),
  interact: async () => {
    await clickWhenShown('Add')
    for (let tries = 0; tries < 50; tries++) {
      const option = [...document.querySelectorAll('[cmdk-item]')].find((item) =>
        item.textContent?.includes('Bea Park')
      )
      if (option instanceof HTMLElement) {
        option.click()
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await clickWhenShown('Add 1 person')
  }
})

const slackState = (): unknown => ({
  ok: true,
  value: {
    state: 'installed',
    teamId: 'T1',
    teamName: 'Acme',
    appId: 'A1',
    botUserId: 'UB',
    installerUserId: 'U-dana',
    installerName: 'Dana Lee',
    postAs: 'person',
    poster: { name: 'Dana Lee' }
  }
})

function slackSetupDone(subject: Bot): ReturnType<typeof defineFixture> {
  return defineFixture({
    width: 1100,
    setup: () => {
      stubBots([subject])
      Reflect.set(window.api, 'botSlack', { state: async () => slackState(), members: notAnswered })
      withBotConnectorRuntime(window.api)
    },
    render: () => (
      <ConfirmationDialogProvider>
        <BotSlackSetupDialog bot={subject} teamId="T1" open onOpenChange={() => {}} />
      </ConfirmationDialogProvider>
    )
  })
}

const longSlackBot: Bot = { ...slackBot, name: longScout.name }

// Slack's setup, once installed: how to ask it, before Done.
export const slackSetupInstalled = slackSetupDone(slackBot)
// A long bot name: the title and the mention end in an ellipsis on one line.
export const slackSetupInstalledLongName = slackSetupDone(longSlackBot)

// A Full access bot's Slack row: the advice and what Sam reaches.
export const slackRowOpenSetup = defineFixture({
  width: 720,
  setup: () => {
    publishBots([{ ...slackBot, permissionMode: 'full-access', agent: 'codex' }])
    Reflect.set(window.api, 'botSlack', { state: async () => slackState(), members: notAnswered })
  },
  render: () => (
    <ConfirmationDialogProvider>
      <BotSlackCard
        bot={{ ...slackBot, permissionMode: 'full-access', agent: 'codex' }}
        defaultOpen
      />
    </ConfirmationDialogProvider>
  )
})
