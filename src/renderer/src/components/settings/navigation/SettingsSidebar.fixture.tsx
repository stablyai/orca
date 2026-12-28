import {
  Bell,
  Cpu,
  FolderTree,
  GitBranch,
  Globe,
  KeyRound,
  Keyboard,
  MessageSquare,
  Network,
  Palette,
  Plug,
  Puzzle,
  Server,
  Settings,
  Share2,
  Shield,
  Smartphone,
  Sparkles,
  Terminal,
  Wrench
} from 'lucide-react'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { SettingsSetupGuideProgress } from '../setup-guide/settings-setup-guide-progress'
import { useTranslate } from '@/i18n/use-translate'
import { buildSettingsPageRows, buildSettingsPageNavGroups } from './settings-pages'
import { buildSettingsNavigationMetadata } from './build-settings-navigation-metadata'
import { i18n } from '../../../i18n/i18n'
import { SettingsHeader } from './SettingsHeader'
import { SettingsSidebar } from './SettingsSidebar'
import type { SettingsSearchResult } from './settings-search-results'

const MOCK_GROUPS = [
  {
    id: 'top',
    title: null,
    sections: [
      { id: 'general', title: 'General', icon: Settings },
      { id: 'appearance', title: 'Appearance', icon: Palette },
      { id: 'plugins', title: 'Plugins', icon: Puzzle, badge: 'Alpha' }
    ]
  },
  {
    id: 'agents',
    title: 'Agents',
    sections: [
      { id: 'agents', title: 'Agents', icon: Sparkles },
      { id: 'accounts', title: 'AI Provider Accounts', icon: KeyRound },
      { id: 'bots', title: 'Bots', icon: BotFaceIcon },
      { id: 'chat', title: 'Chat & voice', icon: MessageSquare },
      { id: 'orchestration', title: 'Orchestration', icon: Network },
      { id: 'automations', title: 'Automations', icon: Cpu },
      { id: 'browser', title: 'Browser & computer use', icon: Globe },
      { id: 'share-skills', title: 'Skills & MCP', icon: Wrench }
    ]
  },
  {
    id: 'connections',
    title: 'Connections',
    sections: [
      { id: 'servers', title: 'Remote hosts', icon: Server },
      { id: 'mobile', title: 'Mobile', icon: Smartphone },
      { id: 'integrations', title: 'Integrations', icon: Plug },
      { id: 'artifacts', title: 'Sharing', icon: Share2 }
    ]
  },
  {
    id: 'workspace',
    title: 'Workspace',
    sections: [
      { id: 'workspace-cleanup', title: 'Workspaces & input', icon: FolderTree },
      { id: 'terminal', title: 'Terminal', icon: Terminal },
      { id: 'git', title: 'Git & review', icon: GitBranch }
    ]
  },
  {
    id: 'app',
    title: 'App',
    sections: [
      { id: 'notifications', title: 'Notifications', icon: Bell },
      { id: 'shortcuts', title: 'Keyboard shortcuts', icon: Keyboard },
      { id: 'privacy', title: 'Privacy & security', icon: Shield }
    ]
  }
]

const MOCK_REPOS = Array.from({ length: 12 }, (_, index) => ({
  id: `repo-${index + 1}`,
  title: `sample-workspace-${String(index + 1).padStart(2, '0')}`
}))

const MOCK_BOT_SECTIONS = Array.from({ length: 25 }, (_, index) => ({
  id: `bot-mock-${index + 1}`,
  title: `Sample bot ${String(index + 1).padStart(2, '0')}`,
  description: '',
  icon: BotFaceIcon,
  searchEntries: [],
  group: 'setup' as const
}))

const MOCK_SEARCH_CANDIDATES: SettingsSearchResult[] = [
  ...MOCK_GROUPS.flatMap((group) =>
    group.sections.map((section) => ({
      key: `${section.id}\u0000${section.title}`,
      section: {
        id: section.id,
        title: section.title,
        description: '',
        icon: section.icon,
        group: 'general' as const,
        searchEntries: []
      },
      entry: { title: section.title, keywords: ['setting', 'option', 'font', 'theme'] },
      isPane: true,
      targetId: section.id
    }))
  ),
  ...Array.from({ length: 24 }, (_, index) => ({
    key: `terminal\u0000Terminal option ${index + 1}`,
    section: {
      id: 'terminal',
      title: 'Terminal',
      description: '',
      icon: Terminal,
      group: 'general' as const,
      searchEntries: []
    },
    entry: {
      title: `Terminal font & scrollback option ${index + 1}`,
      keywords: ['font', 'terminal', 'size', 'option']
    },
    isPane: false,
    targetId: `terminal-opt-${index + 1}`
  })),
  {
    key: 'appearance\u0000Unique single match target',
    section: {
      id: 'appearance',
      title: 'Appearance',
      description: '',
      icon: Palette,
      group: 'general' as const,
      searchEntries: []
    },
    entry: { title: 'Unique single match target', keywords: ['unique-one-item'] },
    isPane: false,
    targetId: 'unique-single'
  }
]

function SidebarShell({
  height = 460,
  emptyProjects = false,
  narrow = false,
  activeSectionId = 'agents',
  setupGuideProgress,
  withBots = false
}: {
  height?: number
  emptyProjects?: boolean
  narrow?: boolean
  activeSectionId?: string
  setupGuideProgress?: SettingsSetupGuideProgress
  withBots?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const sections = [
    ...buildSettingsNavigationMetadata(
      { repos: [], isMac: true, isWindows: false, isWebClient: false, mcpServersAvailable: true },
      t
    ),
    ...(withBots ? MOCK_BOT_SECTIONS : [])
  ]
  const pageRows = buildSettingsPageRows(sections, t)
  return (
    <div
      className="flex overflow-hidden bg-background text-foreground"
      style={{ height: `${height}px` }}
    >
      <div className={narrow ? 'flex w-[220px] shrink-0 [&>aside]:w-[220px]' : 'flex shrink-0'}>
        <SettingsSidebar
          activeSectionId={activeSectionId}
          settings={null}
          pageGroups={buildSettingsPageNavGroups(pageRows, t)}
          pageRows={pageRows}
          repoSections={emptyProjects ? [] : MOCK_REPOS}
          projectTree={
            emptyProjects ? [] : MOCK_REPOS.map((section) => ({ kind: 'repo', section, depth: 0 }))
          }
          searchCandidates={MOCK_SEARCH_CANDIDATES}
          searchAutoFocus={false}
          setupGuideProgress={setupGuideProgress}
          onBack={() => {}}
          onSelectSection={() => {}}
          onOpenSearchResult={() => {}}
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col bg-background">
        <SettingsHeader title="Agents" onParent={() => {}} onClose={() => {}} />
        <div className="flex-1 p-5 text-xs text-muted-foreground">Sample settings pane content</div>
      </div>
    </div>
  )
}

const MOCK_ONBOARDING_PROGRESS: SettingsSetupGuideProgress = {
  ready: true,
  doneCount: 2,
  total: 5,
  firstIncompleteStepId: null
}

const DEFAULT_SETTINGS = getDefaultSettings('/tmp/mock-home')

export const rest = defineFixture({
  width: 520,
  render: () => <SidebarShell />,
  interact: async (frame) => {
    await i18n.changeLanguage('en')
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const aside = frame.querySelector('aside')
    if (!aside) {
      throw new Error('Missing sidebar')
    }
    const asideLeft = aside.getBoundingClientRect().left
    const backBtn = aside.querySelector('button')
    const backIcon = backBtn?.querySelector('svg')
    const backLabel = backBtn?.querySelector('span')
    const searchIcon = aside.querySelector('input')?.parentElement?.querySelector('svg')
    const searchInput = aside.querySelector('input')
    const heading = aside.querySelector('p')
    const navBtn = aside.querySelector<HTMLButtonElement>('button[data-current="true"]')
    const navIcon = navBtn?.querySelector('svg')
    const navLabel = navBtn?.querySelector('span')
    if (
      !backIcon ||
      !backLabel ||
      !searchIcon ||
      !searchInput ||
      !heading ||
      !navIcon ||
      !navLabel
    ) {
      throw new Error('Missing expected sidebar elements')
    }
    const assertRail = (name: string, actual: number, expected: number): void => {
      if (Math.abs(actual - expected) > 1) {
        throw new Error(`${name} rail mismatch: got ${actual.toFixed(1)}px, expected ${expected}px`)
      }
    }
    assertRail('Back icon', backIcon.getBoundingClientRect().left - asideLeft, 24)
    assertRail('Search icon', searchIcon.getBoundingClientRect().left - asideLeft, 24)
    assertRail('Nav icon', navIcon.getBoundingClientRect().left - asideLeft, 24)
    assertRail('Back label', backLabel.getBoundingClientRect().left - asideLeft, 48)
    assertRail('Nav label', navLabel.getBoundingClientRect().left - asideLeft, 48)
    assertRail('Search box', searchInput.getBoundingClientRect().left - asideLeft, 12)
  }
})

export const signedInAccount = defineFixture({
  width: 520,
  store: {
    orcaProfileAuthStatus: {
      activeProfileId: 'local-default',
      configured: true,
      state: 'connected',
      persistence: 'encrypted',
      cloud: {
        cloudProfileId: 'cloud-1',
        userId: 'user-1',
        email: 'mara@northwind.dev',
        displayName: 'Mara Lin',
        linkedAt: 1
      }
    }
  },
  render: () => <SidebarShell height={760} />
})

export const scrolled = defineFixture({
  width: 520,
  render: () => <SidebarShell />,
  interact: async (frame) => {
    await i18n.changeLanguage('en')
    const scroller = frame.querySelector<HTMLDivElement>('aside .overflow-y-auto')
    if (!scroller) {
      throw new Error('Missing nav scroller')
    }
    const topBefore = scroller.getBoundingClientRect().top
    scroller.scrollTop = 64
    scroller.dispatchEvent(new Event('scroll', { bubbles: false }))
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const topAfter = scroller.getBoundingClientRect().top
    if (Math.abs(topAfter - topBefore) > 0.1) {
      throw new Error(`Layout shift on scroll: ${topBefore} -> ${topAfter}`)
    }
  }
})

export const onboardingRest = defineFixture({
  width: 520,
  render: () => <SidebarShell setupGuideProgress={MOCK_ONBOARDING_PROGRESS} />,
  interact: async (frame) => {
    await i18n.changeLanguage('en')
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const onboardingBtn = Array.from(frame.querySelectorAll('aside button')).find((btn) =>
      btn.textContent?.includes('Onboarding checklist')
    )
    if (!onboardingBtn) {
      throw new Error('Onboarding checklist row did not render')
    }
    const asideLeft = frame.querySelector('aside')!.getBoundingClientRect().left
    const ring = onboardingBtn.querySelector('svg') ?? onboardingBtn.firstElementChild
    const label = onboardingBtn.querySelector('span.wrap-anywhere')
    if (ring && Math.abs(ring.getBoundingClientRect().left - asideLeft - 24) > 1) {
      throw new Error(
        `Onboarding icon rail mismatch: ${ring.getBoundingClientRect().left - asideLeft}`
      )
    }
    if (label && Math.abs(label.getBoundingClientRect().left - asideLeft - 48) > 1) {
      throw new Error(
        `Onboarding label rail mismatch: ${label.getBoundingClientRect().left - asideLeft}`
      )
    }
  }
})

export const onboardingScrolled = defineFixture({
  width: 520,
  render: () => <SidebarShell setupGuideProgress={MOCK_ONBOARDING_PROGRESS} />,
  interact: async (frame) => {
    await i18n.changeLanguage('en')
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const scroller = frame.querySelector<HTMLDivElement>('aside .overflow-y-auto')
    if (scroller) {
      const topBefore = scroller.getBoundingClientRect().top
      scroller.scrollTop = 64
      scroller.dispatchEvent(new Event('scroll', { bubbles: false }))
      await new Promise((resolve) => requestAnimationFrame(resolve))
      const topAfter = scroller.getBoundingClientRect().top
      if (Math.abs(topAfter - topBefore) > 0.1) {
        throw new Error(`Onboarding layout shift on scroll: ${topBefore} -> ${topAfter}`)
      }
    }
  }
})

export const searchManyScrolled = defineFixture({
  width: 520,
  store: { settingsSearchInputQuery: 'font' },
  render: () => <SidebarShell height={380} />,
  interact: async (frame) => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
    const scroller = frame.querySelector<HTMLDivElement>('aside .overflow-y-auto')
    if (scroller) {
      scroller.scrollTop = 80
      scroller.dispatchEvent(new Event('scroll', { bubbles: false }))
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  }
})

export const searchSingleItem = defineFixture({
  width: 520,
  store: { settingsSearchInputQuery: 'unique-one-item' },
  render: () => <SidebarShell height={380} />
})

export const searchNoMatch = defineFixture({
  width: 520,
  store: { settingsSearchInputQuery: 'zzzz-no-match' },
  render: () => <SidebarShell height={380} />
})

export const expandedPage = defineFixture({
  width: 520,
  render: () => <SidebarShell activeSectionId="advanced" />
})

function assertNoBotRows(frame: HTMLElement): void {
  const buttons = Array.from(frame.querySelectorAll('aside button'))
  if (buttons.some((button) => button.textContent?.includes('Sample bot'))) {
    throw new Error('Per-bot rows should not list in the sidebar')
  }
}

export const manyBots = defineFixture({
  width: 520,
  render: () => <SidebarShell withBots height={720} />,
  interact: async (frame) => assertNoBotRows(frame)
})

export const manyBotsBotOpen = defineFixture({
  width: 520,
  render: () => <SidebarShell withBots height={720} activeSectionId="bot-mock-3" />,
  interact: async (frame) => {
    assertNoBotRows(frame)
    const current = frame.querySelector('aside button[data-current="true"]')
    if (current?.textContent !== 'Bots') {
      throw new Error(`Bots row should be current, got ${current?.textContent ?? 'none'}`)
    }
  }
})

export const emptyProjects = defineFixture({
  width: 520,
  render: () => <SidebarShell emptyProjects />
})

export const narrowGerman = defineFixture({
  width: 440,
  store: { settings: { ...DEFAULT_SETTINGS, uiLanguage: 'de' } },
  render: () => <SidebarShell narrow />,
  interact: async () => {
    await i18n.changeLanguage('de')
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
})
