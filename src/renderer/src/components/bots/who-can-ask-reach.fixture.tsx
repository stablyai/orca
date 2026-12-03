import { defineFixture } from '../../component-fixtures/component-fixture'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../shared/bot-types'
import {
  GitHubSetup,
  acme,
  atNarrowestDialog,
  linearDialog,
  linearWorkspace,
  openGitHubSetup,
  orcaBotTest,
  scout,
  stubConnectors,
  triage
} from './connector-setup-stubs.test-fixture'

// The setup dialogs' compact Who can ask once someone else is on it: the warning line, and what they
// reach once it is opened.
const linearPeople: Bot = {
  ...triage,
  members: [
    { id: 'L-sam', name: 'Sam Lee', source: 'linear', workspaceId: acme.workspaceId },
    { id: 'L-priya', name: 'Priya Nair', source: 'linear', workspaceId: acme.workspaceId }
  ]
}
const gitHubPeople: Bot = {
  ...triage,
  members: [{ id: 'G-bartholomew', name: 'Bartholomew Featherstonehaugh', source: 'github' }]
}

async function openReach(): Promise<void> {
  for (let tries = 0; tries < 50; tries++) {
    const trigger = [...document.querySelectorAll<HTMLElement>('[aria-expanded]')].find((node) =>
      node.textContent?.includes('They act as you')
    )
    if (trigger) {
      trigger.click()
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

// Ask for approval, with Google on: both show in the reach list.
const linearAskGoogle: Bot = { ...linearPeople, permissionMode: 'ask', google: true }

function linear(
  narrow: boolean,
  open: boolean,
  bot = linearPeople
): ReturnType<typeof defineFixture> {
  return defineFixture({
    width: 1100,
    setup: () => {
      stubConnectors([linearWorkspace({})], [orcaBotTest])
      publishBots([bot, scout])
    },
    render: () => linearDialog(bot),
    interact: async () => {
      if (narrow) {
        await atNarrowestDialog()
      }
      if (open) {
        await openReach()
      }
    }
  })
}

function gitHub(narrow: boolean, open: boolean): ReturnType<typeof defineFixture> {
  return defineFixture({
    width: 1100,
    setup: () => {
      stubConnectors([], [orcaBotTest])
      publishBots([gitHubPeople, scout])
      openGitHubSetup(gitHubPeople)
    },
    render: () => <GitHubSetup bot={gitHubPeople} />,
    interact: async () => {
      if (narrow) {
        await atNarrowestDialog()
      }
      if (open) {
        await openReach()
      }
    }
  })
}

export const linearCollapsed = linear(false, false)
export const linearExpanded = linear(false, true)
export const linearNarrowExpanded = linear(true, true)
export const linearAskGoogleExpanded = linear(false, true, linearAskGoogle)
export const gitHubCollapsed = gitHub(false, false)
export const gitHubExpanded = gitHub(false, true)
export const gitHubNarrowCollapsed = gitHub(true, false)
export const gitHubNarrowExpanded = gitHub(true, true)
