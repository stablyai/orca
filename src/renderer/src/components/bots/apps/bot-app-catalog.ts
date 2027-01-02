// What "Add to <bot>" lists: each app once, under the route that reaches it directly (Orca's own
// connector, later an official server), in its natural category; Composio's apps in a section of
// their own. A new MCP app is one BOT_MCP_APPS entry and its logo in BotAppBrandLogo.
import type { ConnectorPluginApp } from '#shared/connector-bot-plugin-contract'
import { translate } from '@/i18n/i18n'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import type { BotConnector } from '../connectors/bot-connectors'
import {
  BOT_APP_CATEGORIES,
  BOT_MCP_APPS,
  type BotAppCategory,
  type BotMcpApp
} from '#shared/bots/connectors/bot-mcp-apps'
import {
  COMPOSIO_CURATED_APPS,
  type ComposioCuratedApp
} from '#shared/composio/composio-curated-apps'
import { botMcpAppLine } from '#shared/bots/connectors/bot-app-lines'

export type { BotAppCategory }
export { BOT_APP_CATEGORIES }

export function botAppCategoryName(category: BotAppCategory): string {
  switch (category) {
    case 'coding':
      return translate('bots.apps.category.coding', 'Coding')
    case 'chat':
      return translate('bots.apps.category.chat', 'Chat')
    case 'monitoring':
      return translate('bots.apps.category.monitoring', 'Monitoring')
    case 'docs':
      return translate('bots.apps.category.docs', 'Docs and projects')
    case 'mail':
      return translate('bots.apps.category.mail', 'Mail and meetings')
    case 'sales':
      return translate('bots.apps.category.sales', 'Sales and support')
    case 'design':
      return translate('bots.apps.category.design', 'Design')
  }
}

/** An app the bot reaches directly. `composio` names the same app in Composio's catalog. */
export type BotDirectApp = { category: BotAppCategory; composio?: readonly string[] } & (
  | {
      /** One of Orca's own connectors, set up by its own dialogs. */
      route: 'connector'
      connector: Exclude<BotConnector['id'], 'webhooks'>
    }
  | {
      /** A chat app that a plugin connects. */
      route: 'plugin'
      plugin: ConnectorPluginApp
    }
  | {
      /** An MCP server: added to the bot's tools by URL under `id`, then signed in to in a browser. */
      route: 'mcp'
      id: string
      name: string
      line: string
      url: string
      variable?: BotMcpApp['variable']
      signIn: BotMcpApp['signIn']
    }
)

export const DIRECT_APPS: readonly BotDirectApp[] = [
  { route: 'connector', connector: 'github', category: 'coding', composio: ['github'] },
  { route: 'connector', connector: 'slack', category: 'chat', composio: ['slack'] },
  { route: 'connector', connector: 'teams', category: 'chat' },
  { route: 'connector', connector: 'discord', category: 'chat', composio: ['discord'] },
  { route: 'connector', connector: 'telegram', category: 'chat' },
  { route: 'connector', connector: 'imessage', category: 'chat' },
  { route: 'connector', connector: 'lark', category: 'chat' },
  { route: 'connector', connector: 'linear', category: 'docs', composio: ['linear'] },
  { route: 'connector', connector: 'google', category: 'mail', composio: ['gmail'] },
  ...BOT_MCP_APPS.map(
    ({ id, name, line, url, variable, signIn, category, composio }): BotDirectApp => ({
      route: 'mcp',
      id,
      name,
      line,
      url,
      variable,
      signIn,
      category,
      composio
    })
  )
]

/** A row's one line: what the app does for the bot, before it is added. */
export function directAppLine(app: BotDirectApp): string {
  if (app.route === 'mcp') {
    return botMcpAppLine(app, translate)
  }
  if (app.route === 'plugin') {
    return translate('bots.pluginChat.through', 'Through the plugin {{plugin}}', {
      plugin: app.plugin.pluginKey
    })
  }
  switch (app.connector) {
    case 'github':
      return translate('bots.apps.line.github', 'Mentions and events on issues and PRs')
    case 'slack':
      return translate('bots.apps.line.slack', 'Messages and mentions')
    case 'discord':
      return translate('bots.apps.line.discord', 'Channels, threads, and direct messages')
    case 'teams':
      return translate('bots.apps.line.teams', 'Channels, threads, and direct messages')
    case 'imessage':
      return translate('bots.imessage.description', 'Chat through iMessage on a Mac.')
    case 'telegram':
      return translate('bots.apps.line.telegram', 'Groups, topics, and direct messages')
    case 'lark':
      return translate('bots.apps.line.lark', 'Groups, threads, and direct messages')
    case 'linear':
      return translate('bots.apps.line.linear', 'Assigned issues and mentions')
    case 'google':
      return translate('bots.apps.line.google', 'Gmail, Calendar and Drive, as you')
  }
}

const DIRECT_COMPOSIO = new Set(DIRECT_APPS.flatMap((app) => app.composio ?? []))

/** Whether a Composio app also has a direct route, so it is listed under Composio only in its full catalog. */
function hasDirectRoute(slug: string): boolean {
  return DIRECT_COMPOSIO.has(slug)
}

/** How many curated Composio apps the All apps list shows before "Browse all Composio apps". */
export const COMPOSIO_FIRST_LOOK = 6

/** The curated Composio apps the section offers: none with a direct route, none the bot already has. */
export function curatedComposioApps(connected: ReadonlySet<string>): ComposioCuratedApp[] {
  return COMPOSIO_CURATED_APPS.filter(
    (app) => !hasDirectRoute(app.slug) && !connected.has(app.slug)
  )
}

const SEARCH_WORD_SEPARATOR = /\s+/
let lastAppQuery = ''
let lastAppQueryWords: readonly ComposedSearchQuery[] = []

function getAppQueryWords(trimmed: string): readonly ComposedSearchQuery[] {
  if (trimmed === lastAppQuery) {
    return lastAppQueryWords
  }
  const words = [...new Set(foldSearchText(trimmed).split(SEARCH_WORD_SEPARATOR))].map(
    toComposedSearchQuery
  )
  lastAppQuery = trimmed
  lastAppQueryWords = words
  return words
}

export function matchesAppQuery(query: string, ...texts: string[]): boolean {
  const trimmed = query.trim()
  if (trimmed.length === 0) {
    return true
  }
  const words = getAppQueryWords(trimmed)
  if (words.length === 1) {
    const [word] = words
    return texts.some((text) => includesComposedSearchText(foldSearchText(text), word))
  }
  const foldedTexts = texts.map((text) => foldSearchText(text))
  return words.every((word) => foldedTexts.some((text) => includesComposedSearchText(text, word)))
}
