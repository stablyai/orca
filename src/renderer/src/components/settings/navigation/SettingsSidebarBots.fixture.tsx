import { Blocks, FlaskConical, Settings, Terminal } from 'lucide-react'
import { mascotAvatar, PICKABLE_BOT_MASCOT_IDS } from '../../../../../shared/bot-avatar'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SettingsSidebar } from './SettingsSidebar'
import type { SettingsProjectNavSection } from './SettingsProjectNavRow'

const BOT_NAMES = [
  'Release Foreman',
  'PR Shepherd',
  'Docs Gardener',
  'Triage Scout',
  'Foreman RS-2000',
  'Inbox Keeper',
  'Night Watch'
]

const botSections = BOT_NAMES.map((name, index) => ({
  id: `bot-${index + 1}`,
  title: name,
  icon: Settings,
  bot: {
    id: `bot-${index + 1}`,
    name,
    hostId: 'local' as const,
    avatar: mascotAvatar(PICKABLE_BOT_MASCOT_IDS[index % PICKABLE_BOT_MASCOT_IDS.length])
  }
}))

const generalGroups: React.ComponentProps<typeof SettingsSidebar>['generalGroups'] = [
  {
    id: 'interface',
    title: 'Interface',
    sections: [{ id: 'terminal', title: 'Terminal', icon: Terminal }]
  },
  {
    id: 'advanced',
    title: 'Advanced',
    sections: [
      { id: 'experimental', title: 'Experimental', icon: FlaskConical },
      { id: 'plugins', title: 'Plugins', icon: Blocks, badge: 'ALPHA' }
    ]
  },
  { id: 'bots', title: 'Bots', sections: botSections }
]

const repoSections: SettingsProjectNavSection[] = ['kite', 'orca', 'magiceverse'].map((title) => ({
  id: `repo-${title}`,
  title
}))

function SeededSettingsNav({ activeSectionId }: { activeSectionId: string }): React.JSX.Element {
  return (
    <div className="flex h-[780px] bg-background text-foreground">
      <SettingsSidebar
        settings={null}
        activeSectionId={activeSectionId}
        generalGroups={generalGroups}
        repoSections={repoSections}
        projectTree={repoSections.map((section) => ({ kind: 'repo', section, depth: 0 }))}
        searchCandidates={[]}
        onBack={() => {}}
        onSelectSection={() => {}}
        onOpenSearchResult={() => {}}
      />
    </div>
  )
}

/** Folds the Bots group by its header button; a build without the fold leaves it open. */
async function foldBots(frame: HTMLElement): Promise<void> {
  const header = [...frame.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(
    (button) => button.textContent?.trim() === 'Bots'
  )
  header?.click()
  await new Promise((resolve) => requestAnimationFrame(resolve))
}

export const botsExpandedOnBotPage = defineFixture({
  width: 280,
  render: () => <SeededSettingsNav activeSectionId="bot-3" />
})

export const botsCollapsedOnPlugins = defineFixture({
  width: 280,
  render: () => <SeededSettingsNav activeSectionId="plugins" />,
  interact: foldBots
})
