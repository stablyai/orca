import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureBot } from '../../../component-fixtures/fixture-bots'
import { BotReportsToSelect } from './BotReportsToRow'
import { SettingsInsetGroup } from './BotSettingsRows'

const chief = fixtureBot('chief', 'Chief', 'H1', { agent: 'codex' })
const lead = fixtureBot('lead', 'PR review lead', 'K2', { agent: 'codex', reportsTo: 'chief' })
const reviewer = fixtureBot('reviewer', 'Reviewer (Claude)', 'D1', { reportsTo: 'chief' })
const release = fixtureBot('release', 'Release manager', 'M1')
// Its saved line names a bot that is gone, as a hand-edited record could.
const tester = fixtureBot('tester', 'Tester', 'B1', { reportsTo: 'gone' })
// Its manager is there, but that manager's own line is the damaged one.
const helper = fixtureBot('helper', 'Helper', 'E1', { reportsTo: 'tester' })
const BOTS = [chief, lead, reviewer, release, tester, helper]
// A record may hold any id, the owner option's value included.
const desk = fixtureBot('owner', 'Front desk', 'M1')
const clerk = fixtureBot('clerk', 'Clerk', 'D1', { reportsTo: 'owner' })

function Row({
  bot,
  bots = BOTS
}: {
  bot: typeof chief
  bots?: (typeof chief)[]
}): React.JSX.Element {
  return (
    <div className="settings-view-shell bg-background px-8 py-6">
      <div data-bot-settings-root className="@container/settings-view">
        <SettingsInsetGroup title="Agent">
          <BotReportsToSelect bot={bot} bots={bots} save={async () => {}} />
        </SettingsInsetGroup>
      </div>
    </div>
  )
}

export const reportsToBot = defineFixture({ width: 520, render: () => <Row bot={reviewer} /> })

// Chief has reports, so the row says they follow it.
export const reportsToOwner = defineFixture({ width: 520, render: () => <Row bot={chief} /> })

// No choice is shown as current, so picking You is a change and clears the saved line.
export const unusableLine = defineFixture({ width: 520, render: () => <Row bot={tester} /> })

async function openMenu(frame: HTMLElement): Promise<void> {
  const trigger = frame.querySelector<HTMLElement>('[data-slot="select-trigger"]')
  trigger?.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
  )
  trigger?.click()
  await new Promise((resolve) => setTimeout(resolve, 300))
}

// Release manager can pick You or Chief: PR review lead and Reviewer report to Chief already.
export const choices = defineFixture({
  width: 520,
  render: () => (
    <div className="pb-32">
      <Row bot={release} />
    </div>
  ),
  interact: openMenu
})

// Helper's saved manager shows as current but cannot be picked: a save would refuse it.
export const managerOnDamagedLine = defineFixture({
  width: 520,
  render: () => (
    <div className="pb-40">
      <Row bot={helper} />
    </div>
  ),
  interact: openMenu
})

// Clerk's saved line shows as Front desk, never as You, though that bot's id is the word owner.
export const managerWithOwnerId = defineFixture({
  width: 520,
  render: () => (
    <div className="pb-32">
      <Row bot={clerk} bots={[desk, clerk]} />
    </div>
  ),
  interact: openMenu
})
