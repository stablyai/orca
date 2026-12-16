import React from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import type {
  PluginMarketplaceHostListing,
  PluginMarketplaceHostSourceState
} from '../../../../preload/api/plugins/plugin-host-api'
import { usePluginInstallCountsStore } from '@/store/plugins/installation/plugin-install-counts'
import PluginsPage from './PluginsPage'

// Invented plugins at real catalog scale: a small official catalog and a ~1,000-plugin community one.
const OFFICIAL_ID = 'official'
const COMMUNITY_ID = 'community'
const DAY_MS = 24 * 60 * 60 * 1000

const SOURCES: PluginMarketplaceHostSourceState[] = [
  {
    id: OFFICIAL_ID,
    source: { kind: 'git', url: 'https://github.com/stablyai/orca-plugins.git', ref: 'main' },
    addedAt: 0,
    marketplace: {
      name: 'Orca Official Plugins',
      owner: 'stablyai',
      resolvedCommit: 'a',
      fetchedAt: 0
    },
    stale: false,
    official: true
  },
  {
    id: COMMUNITY_ID,
    source: {
      kind: 'git',
      url: 'https://github.com/stablyai/orca-community-plugins.git',
      ref: 'main'
    },
    addedAt: 0,
    marketplace: {
      name: 'Orca Community Plugins',
      owner: 'stablyai',
      resolvedCommit: 'b',
      fetchedAt: 0
    },
    stale: false,
    official: false
  }
]

const OFFICIAL: [string, string, string[], number][] = [
  [
    'Daybreak Theme',
    'A bright, calm light theme with matching terminal colors.',
    ['themes'],
    21900
  ],
  [
    'Sketchpad',
    'Draw and edit hand-drawn style diagrams right beside your code.',
    ['editors'],
    12800
  ],
  ['Pastel Night', 'Soft pastel dark theme for the app, code and terminal.', ['themes'], 11200],
  ['Deep Sea Theme', 'A quiet dark theme tuned for long sessions.', ['themes'], 10100],
  ['Glyph Icons', 'Colorful file icons for hundreds of file types.', ['icons'], 9900],
  ['Doc Viewer', 'Open word-processor documents read-only in a tab.', ['editors'], 9400],
  ['Vampire Theme', 'A dark theme with vivid purples and pinks.', ['themes'], 8600],
  ['Pure Black', 'True black backgrounds for OLED screens.', ['themes'], 8400],
  ['Grid Viewer', 'Browse spreadsheets and CSV files as a sortable grid.', ['editors'], 7900],
  ['City Lights', 'Neon city-at-night colors for code and terminal.', ['themes'], 7300],
  ['Atom Dark', 'A familiar dark editor palette, everywhere in the app.', ['themes'], 6800],
  ['Retro Warm', 'Warm retro browns and oranges for long evenings.', ['themes'], 6000],
  ['Ember Dusk', 'A dusky dark theme with ember accents.', ['themes'], 5900],
  ['Owl Theme', 'A night theme designed for low-light coding.', ['themes'], 4200],
  ['Minimal Icons', 'Quiet monochrome file icons.', ['icons'], 3900],
  ['Fjord Theme', 'Arctic blues for the app and terminal.', ['themes'], 3500],
  ['Paper Light', 'A crisp light theme inspired by printed paper.', ['themes'], 3300],
  ['Rosewood', 'Muted rose and pine tones for dark mode.', ['themes'], 2900],
  ['Table Browser', 'Open local database files and browse their tables.', ['editors'], 2900],
  ['Image Markup', 'Annotate screenshots with arrows, boxes and text.', ['editors'], 2800],
  ['Sun Light', 'A low-contrast light theme with warm yellows.', ['themes'], 2100]
]
const OFFICIAL_SYNTAX = [
  'Game Script',
  'Typeset',
  'Request Files',
  'Shader',
  'Config Files',
  'Query Language',
  'Template Files',
  'Proto Files',
  'Build Files',
  'Lisp',
  'Assembly'
]
const OFFICIAL_TERMINAL = [
  'Retro Terminal',
  'Phosphor',
  'Amber CRT',
  'Matrix',
  'Ocean Term',
  'Slate'
]

const COMMUNITY_TOP: [string, string, string[], number, number][] = [
  [
    'Fleet Monitor',
    'Watch every running agent across projects from one sidebar panel.',
    ['panels', 'commands'],
    5250,
    40
  ],
  [
    'Activity Meter',
    'CPU, memory and network for each worktree in the status bar.',
    ['panels'],
    4490,
    35
  ],
  ['Mono Icons', 'Clean single-color file icons.', ['icons'], 1230, 50],
  ['Living ASCII', 'Animated ASCII art backgrounds for the terminal.', ['themes'], 1220, 30],
  [
    'Agent Deck',
    'A deck of saved prompts you can send to any agent with one key.',
    ['panels', 'commands'],
    1180,
    25
  ],
  [
    'Simplified Chinese',
    'Chinese translation of the Orca interface.',
    ['language-packs'],
    1170,
    60
  ],
  [
    'Skill Usage',
    'See which agent skills ran today and how long they took.',
    ['panels', 'integrations'],
    1170,
    20
  ],
  [
    'Stage Director',
    'Run a script of agent tasks one after another, hands-free.',
    ['commands', 'integrations'],
    1030,
    18
  ],
  [
    'Ensemble',
    'Ask several agents the same question and compare answers side by side.',
    ['panels'],
    910,
    14
  ],
  ['Calm Todo', 'A minimal kanban for the tasks in your repo.', ['panels'], 880, 12],
  ['Slides Viewer', 'Open presentation files read-only in a tab.', ['editors'], 840, 45],
  [
    'Agent Inbox',
    'One inbox for every agent question waiting on you.',
    ['panels', 'integrations'],
    830,
    9
  ],
  ['Warm Paper', 'Warm paper light and charcoal dark themes.', ['themes'], 830, 40],
  ['JSON Explorer', 'Explore large JSON files as a collapsible tree.', ['editors'], 810, 55],
  ['Vietnamese', 'Vietnamese translation of the Orca interface.', ['language-packs'], 800, 70]
]
const WORDS = [
  'Git',
  'Port',
  'Issue',
  'Prompt',
  'Session',
  'Docker',
  'Focus',
  'Branch',
  'Review',
  'Cloud',
  'Timer',
  'Notes',
  'Token',
  'Deploy',
  'Lint',
  'Snippet'
]
const NOUNS = ['Board', 'Watch', 'Helper', 'Panel', 'Tools', 'Sync', 'Lens', 'Runner']
const KINDS = [
  ['panels'],
  ['commands'],
  ['panels', 'integrations'],
  ['themes'],
  ['terminal-themes'],
  ['languages'],
  ['keybindings']
]

const PALETTES = [
  ['#1f2335', '#c0caf5', '#7aa2f7', '#f5f5f0', '#3b3b3b', '#d14d41'],
  ['#282a36', '#f8f8f2', '#ff79c6', '#fafafa', '#383a42', '#a626a4'],
  ['#0b0f14', '#e6e1cf', '#ffb454', '#fcfcfc', '#5c6166', '#fa8d3e'],
  ['#2e3440', '#eceff4', '#88c0d0', '#eceff4', '#2e3440', '#5e81ac']
]

/** Themes ship a content-only release with a palette preview, as the real catalog's do. */
function themeRelease(index: number): PluginMarketplaceHostListing['release'] {
  const [darkBg, darkFg, darkAccent, lightBg, lightFg, lightAccent] =
    PALETTES[index % PALETTES.length]
  return {
    version: '1.0.0',
    commit: 'd'.repeat(40),
    contentHash: 'e'.repeat(64),
    execution: 'data',
    themePreview: [
      {
        label: 'Dark',
        base: 'dark',
        background: darkBg,
        foreground: darkFg,
        accent: darkAccent,
        surface: darkBg
      },
      {
        label: 'Light',
        base: 'light',
        background: lightBg,
        foreground: lightFg,
        accent: lightAccent,
        surface: lightBg
      }
    ]
  } as unknown as PluginMarketplaceHostListing['release']
}

function listing(
  sourceId: string,
  pluginKey: string,
  name: string,
  description: string,
  categories: string[],
  addedDaysAgo?: number
): PluginMarketplaceHostListing {
  const official = sourceId === OFFICIAL_ID
  return {
    marketplaceSourceId: sourceId,
    marketplaceName: official ? 'Orca Official Plugins' : 'Orca Community Plugins',
    marketplaceOwner: 'stablyai',
    marketplaceCommit: 'c'.repeat(40),
    pluginKey,
    source: { kind: 'git', url: 'https://github.com/example/plugins.git', ref: 'main' },
    description,
    categories: official ? [...categories, 'official'] : categories,
    official,
    bundled: false,
    name,
    version: '1.0.0',
    release: categories.includes('themes') ? themeRelease(pluginKey.length) : undefined,
    addedAt:
      addedDaysAgo === undefined
        ? undefined
        : new Date(Date.now() - addedDaysAgo * DAY_MS).toISOString()
  }
}

function buildCatalog(): {
  listings: PluginMarketplaceHostListing[]
  counts: Record<string, number>
} {
  const listings: PluginMarketplaceHostListing[] = []
  const counts: Record<string, number> = {}
  const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  for (const [name, description, categories, installs] of OFFICIAL) {
    const key = `stablyai.orca-${slug(name)}`
    listings.push(listing(OFFICIAL_ID, key, name, description, categories))
    counts[key] = installs
  }
  OFFICIAL_SYNTAX.forEach((name, index) => {
    const key = `stablyai.orca-${slug(name)}-syntax`
    listings.push(
      listing(OFFICIAL_ID, key, name, `Syntax highlighting for ${name}.`, ['syntax', 'languages'])
    )
    counts[key] = 1400 - index * 90
  })
  OFFICIAL_TERMINAL.forEach((name, index) => {
    const key = `stablyai.orca-${slug(name)}-terminal`
    listings.push(
      listing(OFFICIAL_ID, key, name, `${name} colors for the terminal.`, ['terminal-themes'])
    )
    counts[key] = 830 - index * 70
  })
  for (const [name, description, categories, installs, days] of COMMUNITY_TOP) {
    const key = `maker${listings.length}.${slug(name)}`
    listings.push(listing(COMMUNITY_ID, key, name, description, categories, days))
    counts[key] = installs
  }
  for (let index = 0; listings.length < 46 + 1083; index++) {
    const name = `${WORDS[index % WORDS.length]} ${NOUNS[Math.floor(index / WORDS.length) % NOUNS.length]}${index >= 128 ? ` ${Math.floor(index / 128) + 1}` : ''}`
    const key = `maker${index % 211}.${slug(name)}`
    const kind = KINDS[index % KINDS.length]
    const days = index < 12 ? 1 + index * 2 : 40 + (index % 400)
    listings.push(
      listing(
        COMMUNITY_ID,
        key,
        name,
        `An invented ${kind[0]} plugin used to fill the catalog.`,
        kind,
        days
      )
    )
    if (index % 3 !== 0) {
      counts[key] = Math.max(1, Math.round(780 / (1 + index / 6)))
    }
  }
  // Why: official plugins come first in catalog order, as they do in the real catalog list.
  return { listings, counts }
}

const CATALOG = buildCatalog()

function setup(): void {
  useAppStore.setState((state) => ({
    activeView: 'plugins',
    settings: state.settings
      ? {
          ...state.settings,
          experimentalAppRail: true,
          pluginSystemEnabled: true,
          showPluginsButton: true
        }
      : null
  }))
  usePluginInstallCountsStore.setState({ counts: CATALOG.counts })
  window.api = {
    ...window.api,
    plugins: {
      ...window.api.plugins,
      list: async () => [],
      refresh: async () => [],
      onChanged: () => () => {},
      listMarketplaces: async () => SOURCES,
      listMarketplacePlugins: async () => CATALOG.listings,
      refreshMarketplaces: async () => SOURCES,
      getInstallCounts: async () => CATALOG.counts,
      onInstallCountsChanged: () => () => {},
      getLogs: async () => [],
      previewMarketplacePlugin: async () => {
        throw new Error('No preview in fixtures')
      }
    }
  }
}

function Frame({ height }: { height: number }): React.JSX.Element {
  return (
    <div className="flex bg-worktree-sidebar" style={{ height }}>
      <div className="flex min-w-0 flex-1 flex-col pt-2">
        <PluginsPage />
      </div>
    </div>
  )
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function seeAll(frame: HTMLElement, index: number): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const buttons = [...frame.querySelectorAll('button')].filter((button) =>
      button.textContent?.includes('See all')
    )
    if (buttons[index]) {
      buttons[index].click()
      await wait(900)
      return
    }
    await wait(100)
  }
}

export const fold = defineFixture({ width: 1280, setup, render: () => <Frame height={860} /> })

export const fold1600 = defineFixture({ width: 1600, setup, render: () => <Frame height={860} /> })

export const medium = defineFixture({ width: 860, setup, render: () => <Frame height={860} /> })

export const narrow = defineFixture({ width: 480, setup, render: () => <Frame height={860} /> })

export const allPlugins = defineFixture({
  width: 1280,
  setup,
  render: () => <Frame height={860} />,
  interact: (frame) => seeAll(frame, 0)
})

export const themes = defineFixture({
  width: 1280,
  setup,
  render: () => <Frame height={860} />,
  interact: (frame) => seeAll(frame, 1)
})

export const detail = defineFixture({
  width: 1280,
  setup,
  render: () => <Frame height={860} />,
  interact: async (frame) => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const name = [...frame.querySelectorAll<HTMLButtonElement>('[data-plugin-row-name]')].find(
        (button) => button.textContent === 'Fleet Monitor'
      )
      if (name) {
        name.click()
        await wait(900)
        return
      }
      await wait(100)
    }
  }
})
