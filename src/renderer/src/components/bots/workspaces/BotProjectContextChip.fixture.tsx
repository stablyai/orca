import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import type { BotProjectInstructionsIssueKind } from '../../../../../shared/bots/workspaces/bot-project-instructions-issue'
import type { Project } from '../../../../../shared/project/project-types'
import { BotProjectContextChip } from './BotProjectContextChip'

const INSTRUCTIONS_PATH = '.orca/crew.md'
const project: Project = {
  id: 'project-crew',
  displayName: 'Crew',
  badgeColor: '#737373',
  isStandalone: true,
  config: { instructionsPath: INSTRUCTIONS_PATH },
  sourceRepoIds: [],
  createdAt: 1,
  updatedAt: 1
}
const bot = { ...fixtureCos, projectId: project.id }

const chip = (issue: BotProjectInstructionsIssueKind | null) =>
  ({
    width: 320,
    store: { projects: [project] },
    render: () => (
      <BotProjectContextChip
        bot={bot}
        instructionsIssue={issue ? { path: INSTRUCTIONS_PATH, issue } : null}
      />
    ),
    interact: async (frame) => {
      frame.querySelector<HTMLButtonElement>('button')?.click()
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }) satisfies Parameters<typeof defineFixture>[0]

export const fine = defineFixture(chip(null))
export const truncated = defineFixture(chip('truncated'))
export const notFound = defineFixture(chip('notFound'))
export const notAllowed = defineFixture(chip('notAllowed'))
export const unreadable = defineFixture(chip('unreadable'))
export const noLocalCheckout = defineFixture(chip('noLocalCheckout'))
