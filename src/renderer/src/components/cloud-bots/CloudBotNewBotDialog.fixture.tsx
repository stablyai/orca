// New bot with Orca Cloud picked in Computer: its fields replace the agent's.
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { NewBotDialog } from '../bots/NewBotDialog'
import { setCloudBotsAccessForFixtures } from './use-cloud-bots-access'
import {
  REPO_OPTIONS,
  installCloudAgentLoginFixture,
  installCloudBotsFixtureApi,
  ok
} from './cloud-bots-api-fixtures'

const pickOrcaCloud = async (): Promise<void> => {
  document.querySelector<HTMLElement>('[role="dialog"] [role="combobox"]')?.click()
  await new Promise((resolve) => setTimeout(resolve, 200))
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
    option.textContent?.includes('Orca Cloud')
  )
  row?.click()
  await new Promise((resolve) => setTimeout(resolve, 300))
}

export const orcaCloud = defineFixture({
  width: 720,
  setup: () => {
    stubBots([])
    setCloudBotsAccessForFixtures('create')
    installCloudBotsFixtureApi({ listRepoOptions: () => ok(REPO_OPTIONS) })
    installCloudAgentLoginFixture('active')
  },
  render: () => (
    <div className="h-[760px] bg-background">
      <NewBotDialog open onOpenChange={() => {}} />
    </div>
  ),
  interact: pickOrcaCloud
})

/** A team member: Orca Cloud is offered, with who can create one in place of the fields. */
export const orcaCloudMember = defineFixture({
  width: 720,
  setup: () => {
    stubBots([])
    setCloudBotsAccessForFixtures('create', { admin: false })
    installCloudBotsFixtureApi({})
    installCloudAgentLoginFixture('active')
  },
  render: () => (
    <div className="h-[760px] bg-background">
      <NewBotDialog open onOpenChange={() => {}} />
    </div>
  ),
  interact: pickOrcaCloud
})
