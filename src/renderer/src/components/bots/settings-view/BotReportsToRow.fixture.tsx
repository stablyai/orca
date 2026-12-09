import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureBot } from '../../../component-fixtures/fixture-bots'
import { BotReportsToSelect } from './BotReportsToRow'
import { SettingsInsetGroup } from './BotSettingsRows'

const chief = fixtureBot('chief', 'Chief', 'H1', { agent: 'codex' })
const lead = fixtureBot('lead', 'PR review lead', 'K2', { agent: 'codex', reportsTo: 'chief' })
const reviewer = fixtureBot('reviewer', 'Reviewer (Claude)', 'D1', { reportsTo: 'chief' })
const release = fixtureBot('release', 'Release manager', 'M1')
const BOTS = [chief, lead, reviewer, release]

function Row({ bot }: { bot: typeof chief }): React.JSX.Element {
  return (
    <div className="settings-view-shell bg-background px-8 py-6">
      <div data-bot-settings-root className="@container/settings-view">
        <SettingsInsetGroup title="Agent">
          <BotReportsToSelect bot={bot} bots={BOTS} update={async () => null} />
        </SettingsInsetGroup>
      </div>
    </div>
  )
}

export const reportsToBot = defineFixture({ width: 520, render: () => <Row bot={reviewer} /> })

// Chief has reports, so the row names them: they follow it.
export const reportsToOwner = defineFixture({ width: 520, render: () => <Row bot={chief} /> })

// Release manager can pick You or Chief: PR review lead and Reviewer report to Chief already.
export const choices = defineFixture({
  width: 520,
  render: () => (
    <div className="pb-32">
      <Row bot={release} />
    </div>
  ),
  interact: async (frame) => {
    const trigger = frame.querySelector<HTMLElement>('[data-slot="select-trigger"]')
    trigger?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
    trigger?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})
