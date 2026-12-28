// The apps a bot has as tools: the ones Add to <bot> lists (BOT_MCP_APPS) and the ones added by URL.
// The bot's Connectors list and Add to <bot> both read this, so an added app shows in both.
import {
  botToolAppsOf,
  type BotToolApp
} from '../../../../../shared/bots/connectors/bot-connector-entries'
import { botMcpAppUrlTag, botToolOfApp } from '#shared/bots/connectors/bot-mcp-apps'
import type { BotToolsView } from '../tools/bot-tool-checks'
import type { BotDirectApp } from './bot-app-catalog'
import type { DirectRow } from './BotAppsRows'

export type { BotToolApp }

const NO_APPS: BotToolApp[] = []

export function botToolApps(view: BotToolsView): BotToolApp[] {
  if (view.status !== 'ready' || !('own' in view.tools)) {
    return NO_APPS
  }
  return botToolAppsOf(view.tools.own, view.problems)
}

/** A listed app's row in Add to <bot>, with the bot's tool for it when it has one. */
export function mcpAppRow(
  app: Extract<BotDirectApp, { route: 'mcp' }>,
  toolApps: readonly BotToolApp[]
): DirectRow {
  const tool = botToolOfApp(toolApps, app.id)
  const tag = tool && botMcpAppUrlTag(app, tool.detail)
  return {
    app,
    name: app.name,
    added: tool !== undefined,
    tag: tag ?? undefined,
    savedAs: tool?.name
  }
}
