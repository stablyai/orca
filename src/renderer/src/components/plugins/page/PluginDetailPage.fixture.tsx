import type {
  PluginMarketplaceHostInstallPreview,
  PluginMarketplaceHostListing
} from '../../../../../preload/api/plugins/plugin-host-api'
import { parsePluginManifest } from '../../../../../shared/plugins/manifest/plugin-manifest'
import type { PluginPagePreview } from '../state/use-plugin-catalog'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { usePluginInstallCountsStore } from '@/store/plugins/installation/plugin-install-counts'
import {
  pluginListEntryFromInstalled,
  pluginListEntryFromListing,
  type PluginListEntry
} from '../list/plugin-list-entries'
import { PluginDetailPage } from './PluginDetailPage'

function communityListing(
  id: string,
  description: string,
  types: NonNullable<PluginMarketplaceHostListing['release']>['types']
): PluginMarketplaceHostListing {
  return {
    marketplaceSourceId: 'community',
    marketplaceName: 'Orca Community Plugins',
    marketplaceOwner: 'stablyai',
    marketplaceCommit: 'c',
    pluginKey: `octocat.${id}`,
    source: {
      kind: 'git',
      url: 'https://github.com/stablyai/orca-community-plugins.git',
      ref: 'main'
    },
    description,
    categories: ['themes'],
    official: false,
    bundled: false,
    license: 'MIT',
    updatedAt: '2026-11-02T00:00:00Z',
    release: {
      version: '1.1.2',
      commit: 'd'.repeat(40),
      contentHash: 'e'.repeat(64),
      execution: 'data',
      minimumOrca: '1.4.245',
      types,
      repository: `https://github.com/octocat/${id}.git`
    }
  }
}

function entryFor(listing: PluginMarketplaceHostListing): PluginListEntry {
  return {
    ...pluginListEntryFromListing(
      listing,
      [listing.marketplaceSourceId],
      'https://github.com/stablyai/orca-community-plugins.git'
    ),
    installCountEligible: true
  }
}

const main = entryFor(
  communityListing(
    'monospace-themes',
    'Monospace Light and Dark themes for Orca, with app colors, editor syntax highlighting, and matching terminal palettes.',
    ['app-theme', 'terminal-theme']
  )
)
const others = [
  entryFor(
    communityListing('paper-icons', 'Quiet file icons drawn on a paper grid.', ['icon-theme'])
  ),
  entryFor(
    communityListing('nord-terminal', 'Nord colors for every terminal pane.', ['terminal-theme'])
  )
]

function render(
  entries: readonly PluginListEntry[],
  entry = main,
  orcaVersion = '1.4.250',
  fetchPreview: () => Promise<PluginPagePreview> = () => new Promise(() => undefined)
): React.JSX.Element {
  return (
    <div className="p-8">
      <PluginDetailPage
        entry={entry}
        busy={false}
        orcaVersion={orcaVersion}
        logsState={undefined}
        handlers={{
          onOpen: () => undefined,
          onReview: () => undefined,
          onToggleEnabled: () => undefined,
          onRestart: () => undefined,
          onViewLogs: () => undefined,
          onCheckUpdate: () => undefined,
          onRollbackRequest: () => undefined,
          onRemoveRequest: () => undefined
        }}
        fetchPreview={fetchPreview}
        install={{ phaseOf: () => null, install: async () => undefined, dismiss: () => undefined }}
        refreshing={false}
        reloadCatalog={async () => []}
        onConsent={async () => undefined}
        onBack={() => undefined}
        onOpenShortcuts={() => undefined}
        entries={{ installed: entry.installed ? [entry] : [], available: [main, ...entries] }}
        onOpenPlugin={() => undefined}
      />
    </div>
  )
}

function setup(): void {
  usePluginInstallCountsStore.setState({ counts: { [main.pluginKey]: 1280 } })
}

export const communityAuthor = defineFixture({ width: 1100, setup, render: () => render(others) })

// Why: a wide window must not stretch the page or its 16:10 hero edge to edge.
export const wide = defineFixture({ width: 1860, setup, render: () => render(others) })

export const narrow = defineFixture({ width: 640, setup, render: () => render([]) })

const installedMirror = pluginListEntryFromInstalled(
  {
    pluginKey: main.pluginKey,
    name: main.name,
    publisher: 'octocat',
    version: '1.1.2',
    description: main.description ?? undefined,
    status: 'disabled',
    execution: 'data',
    consentFingerprint: 'installed',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [],
    commands: [],
    hasWorker: false,
    restarts: 0,
    source: {
      kind: 'marketplace',
      reference:
        'https://github.com/stablyai/orca-community-plugins.git (plugins/monospace-themes)',
      url: 'https://github.com/stablyai/orca-community-plugins.git',
      path: 'plugins/monospace-themes',
      authorRepository: 'https://github.com/octocat/monospace-themes.git',
      resolvedCommit: 'd'.repeat(40),
      contentHash: 'e'.repeat(64),
      marketplace: {
        reference: 'https://github.com/stablyai/orca-community-plugins.git',
        ref: 'main',
        resolvedCommit: 'c'
      }
    }
  },
  main.listing
)

export const installedMirroredAuthor = defineFixture({
  width: 1100,
  setup,
  render: () => render(others, installedMirror)
})

const unknownAuthor = entryFor({
  ...main.listing!,
  release: { ...main.listing!.release!, repository: undefined }
})
export const unknownAuthorIdentity = defineFixture({
  width: 1100,
  setup,
  render: () => render(others, unknownAuthor)
})

const ticketBoardCapabilities = [
  'storage:own',
  'workspace:read',
  'workspace:write',
  'workspace:create',
  'agent:read',
  'agent:launch',
  'terminal:send',
  'notifications:show'
] as const

const ticketBoardListing: PluginMarketplaceHostListing = {
  ...communityListing(
    'ticket-board',
    'A kanban ticket board in Orca. Move a ticket to In Progress and its agent starts in a fresh worktree; the agent reports back on the ticket and moves it to Review when done.',
    ['worker', 'editor']
  ),
  pluginKey: 'dixitram.ticket-board',
  categories: [],
  release: {
    ...communityListing('ticket-board', '', ['worker', 'editor']).release!,
    version: '0.1.1',
    execution: 'trusted-worker',
    minimumOrca: '1.9.0',
    capabilities: [...ticketBoardCapabilities],
    repository: 'https://github.com/dixitram/ticket-board.git'
  }
}

const ticketBoardManifest = parsePluginManifest({
  manifestVersion: 2,
  execution: 'trusted-worker',
  id: 'ticket-board',
  name: 'Ticket Board',
  publisher: 'dixitram',
  version: '0.1.1',
  engines: { orca: '>=1.9.0' },
  pluginApi: 1,
  main: 'dist/main.js',
  contributes: {
    customEditors: [
      { id: 'board', title: 'Ticket Board', extensions: ['.board'], entry: 'editor/index.html' }
    ]
  },
  capabilities: ticketBoardCapabilities.map((kind) => ({ kind }))
})

const ticketBoard = entryFor(ticketBoardListing)

function renderFullAccess(): React.JSX.Element {
  if (!ticketBoardManifest.ok) {
    return <pre className="p-8 text-destructive">{ticketBoardManifest.error}</pre>
  }
  const preview: PluginMarketplaceHostInstallPreview = {
    marketplaceSourceId: ticketBoardListing.marketplaceSourceId,
    marketplaceName: ticketBoardListing.marketplaceName,
    marketplaceOwner: ticketBoardListing.marketplaceOwner,
    marketplaceCommit: ticketBoardListing.marketplaceCommit,
    pluginKey: ticketBoardListing.pluginKey,
    source: ticketBoardListing.source,
    resolvedCommit: ticketBoardListing.release!.commit,
    contentHash: ticketBoardListing.release!.contentHash,
    consentFingerprint: 'f',
    manifest: ticketBoardManifest.manifest,
    official: false,
    bundled: false
  }
  return render([], ticketBoard, '1.9.0', () => Promise.resolve({ ok: true, preview }))
}

// Why: a full-access community plugin, the consent's most cautious case.
export const fullAccess = defineFixture({ width: 1100, setup, render: renderFullAccess })

export const fullAccessNarrow = defineFixture({ width: 640, setup, render: renderFullAccess })

const linkRoutesListing: PluginMarketplaceHostListing = {
  ...communityListing('link-routes', 'Opens your project hosts in Orca.', ['instructions']),
  release: {
    ...communityListing('link-routes', '', ['instructions']).release!,
    execution: 'declarative',
    minimumOrca: '1.4.324'
  }
}

const linkRoutesManifest = parsePluginManifest({
  manifestVersion: 2,
  execution: 'declarative',
  id: 'link-routes',
  name: 'Link Routes',
  publisher: 'octocat',
  version: '1.1.2',
  engines: { orca: '>=1.4.324' },
  capabilities: [],
  contributes: {
    linkRoutes: [
      {
        hostname: 'docs.example.com',
        destination: 'orca-browser',
        description: 'Project docs read best next to the terminal.'
      },
      { hostname: '*.example.com', destination: 'system-browser' }
    ]
  }
})

function renderLinkRoutes(): React.JSX.Element {
  if (!linkRoutesManifest.ok) {
    return <pre className="p-8 text-destructive">{linkRoutesManifest.error}</pre>
  }
  const preview: PluginMarketplaceHostInstallPreview = {
    ...linkRoutesListing,
    resolvedCommit: linkRoutesListing.release!.commit,
    contentHash: linkRoutesListing.release!.contentHash,
    consentFingerprint: 'f',
    manifest: linkRoutesManifest.manifest
  }
  return render([], entryFor(linkRoutesListing), '1.4.324', () =>
    Promise.resolve({ ok: true, preview })
  )
}

// Why: a marketplace plugin's routes must show before it is installed.
export const linkRoutes = defineFixture({ width: 1100, setup, render: renderLinkRoutes })
