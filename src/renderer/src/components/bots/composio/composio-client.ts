import { openBotHomeTab } from '@/lib/bot-catalog'
import { openBotSettings } from '../bot-settings-open'
import { botHostTarget, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { openConnectorPageByDefault } from '@/lib/connector-page-browser-open'
import { retryBotToolCheck } from '../bot-tools-revision'
import type { Bot } from '../../../../../shared/bot-types'
import type { ComposioApp, ComposioAppPage } from '../../../../../shared/composio/composio-apps'
import type { ComposioSetupApp } from '../../../../../shared/composio/composio-setup-card'
import type { COMPOSIO_SETUP_STARTED_FROM } from '../../../../../shared/rpc-contract/bots-composio-params'

import { rereadAllComposioBots, rereadComposioBot } from './composio-bot-reads'

export {
  type ComposioBotView,
  readComposioBot,
  useComposioBot,
  rereadComposioBot,
  resetComposioClientForTest
} from './composio-bot-reads'

/** Reads the bot again, for a change made from this window. */
function changed(bot: BotRef): void {
  rereadComposioBot(bot)
  retryBotToolCheck()
}

/** Checks the key with Composio and saves it on the host; a card's dialog names its bot and app. */
export async function saveComposioKey(
  key: string,
  where: { hostId: ExecutionHostId; botId?: string; app?: ComposioSetupApp }
): Promise<void> {
  const { hostId, ...from } = where
  await callRuntimeRpc(botHostTarget(hostId), 'bots.composio.setKey', { key, ...from })
  if (from.botId) {
    changed({ hostId, id: from.botId })
  } else {
    rereadAllComposioBots(hostId)
  }
}

export function declineComposioKey(bot: BotRef): Promise<unknown> {
  return callBotRpc(bot, 'bots.composio.declineKey', { botId: bot.id })
}

export function isGoogleBackedComposioApp(app: string): boolean {
  return /^(gmail$|google|youtube)/.test(app)
}

export async function prepareComposioAppConnect(
  bot: BotRef,
  app: string,
  /** A setup card's Connect, with the app's name for the chat's lines. */
  card?: { name: string; reason?: 'expired' }
): Promise<string> {
  const { url } = await callBotRpc<{ url: string }>(bot, 'bots.composio.connect', {
    botId: bot.id,
    app,
    ...(card ? { card } : {})
  })
  changed(bot)
  return url
}

/** Opens Composio's sign-in for actions that go straight to the browser. */
export async function connectComposioApp(bot: BotRef, app: string): Promise<void> {
  const url = await prepareComposioAppConnect(bot, app)
  await openConnectorPageByDefault('cloud', bot, url, {
    googleBacked: isGoogleBackedComposioApp(app)
  })
}

/** Composio's management and help pages open in the default browser. */
export function openComposioPage(url: string): void {
  void window.api.shell.openUrl(url)
}

/** One app as the host sees it now, for a card's Check again. */
export function readComposioApp(bot: BotRef, app: string): Promise<ComposioApp> {
  return callBotRpc(bot, 'bots.composio.app', { botId: bot.id, app })
}

export async function cancelComposioConnect(bot: BotRef, app: string): Promise<void> {
  await callBotRpc(bot, 'bots.composio.cancelConnect', { botId: bot.id, app })
  changed(bot)
}

export async function disconnectComposioApp(bot: BotRef, accountId: string): Promise<void> {
  await callBotRpc(bot, 'bots.composio.disconnect', { botId: bot.id, accountId })
  changed(bot)
}

/** Forgets the owner's key and takes Composio off every bot; the sign-ins stay at Composio. */
export async function removeComposioKey(
  hostId: ExecutionHostId,
  options: { alsoEvents?: boolean } = {}
): Promise<void> {
  await callRuntimeRpc(botHostTarget(hostId), 'bots.composio.removeKey', options)
  rereadAllComposioBots(hostId)
  retryBotToolCheck()
}

/** Gives the bot its Composio tool, for an app with nothing to sign in to. */
export async function addComposioTool(bot: BotRef): Promise<void> {
  await callBotRpc(bot, 'bots.composio.add', { botId: bot.id })
  changed(bot)
}

/** One call past Composio's limit, as the owner checks whether it lifted; the host says if it did. */
export async function checkComposioLimit(bot: BotRef): Promise<void> {
  await callBotRpc(bot, 'bots.composio.checkLimit', null).catch(() => undefined)
  rereadAllComposioBots(bot.hostId)
}

export function readComposioApps(
  bot: BotRef,
  options: { search?: string; cursor?: string }
): Promise<ComposioAppPage> {
  return callBotRpc(bot, 'bots.composio.apps', { botId: bot.id, ...options })
}

/** Opens the bot's chat and starts Composio setup there, with no message in the owner's name. */
export async function startComposioSetupInChat(
  bot: Bot,
  from: (typeof COMPOSIO_SETUP_STARTED_FROM)[number],
  app?: ComposioSetupApp
): Promise<void> {
  await callBotRpc(bot, 'bots.composio.startSetup', {
    botId: bot.id,
    from,
    ...(app ? { app } : {})
  })
  const { activeView, closeSettingsPage } = useAppStore.getState()
  if (activeView === 'settings') {
    closeSettingsPage()
  }
  await openBotHomeTab(bot)
}

export type ComposioEventsStatus = {
  target: 'none' | 'ours' | 'other'
  on: boolean
  /** The project's events hook, the by-hand steps' address; unsigned until a setup ends. */
  ingress?: { hookId: string; signed: boolean }
}

export function readComposioEvents(
  bot: BotRef,
  hookId: string,
  trigger: string
): Promise<ComposioEventsStatus> {
  return callBotRpc(bot, 'bots.composio.eventsStatus', { botId: bot.id, hookId, trigger })
}

/**
 * The events card's one click, or the by-hand steps' Done with the events hook they showed;
 * `replace` is the owner's yes to taking the project's events over.
 */
export async function setUpComposioEvents(
  bot: BotRef,
  hookId: string,
  trigger: { slug: string; config?: string },
  how: 'new' | 'replace' | { byHand: string }
): Promise<ComposioEventsStatus> {
  await callBotRpc(bot, 'bots.composio.setUpEvents', {
    botId: bot.id,
    hookId,
    trigger: trigger.slug,
    ...(trigger.config ? { config: trigger.config } : {}),
    ...(how === 'replace' ? { replace: true } : {}),
    ...(typeof how === 'object' ? { byHand: how.byHand } : {})
  })
  return readComposioEvents(bot, hookId, trigger.slug)
}

/** "I'll do it in Composio": makes the project's events hook, which the by-hand steps copy. */
export function composioEventsByHand(bot: BotRef, hookId: string): Promise<unknown> {
  return callBotRpc(bot, 'bots.composio.eventsByHand', { botId: bot.id, hookId })
}

// A bot whose Tools catalog should open with its search focused, set by "Browse Composio's apps".
let browseRequested: string | null = null

/** True once for the bot "Browse Composio's apps" asked to open. */
export function takeComposioBrowseRequest(botId: string): boolean {
  if (browseRequested !== botId) {
    return false
  }
  browseRequested = null
  return true
}

/** The bot's settings at Tools, where its Composio apps are; `browse` opens the catalog's search. */
export function openBotToolsSettings(botId: string, options: { browse?: boolean } = {}): void {
  browseRequested = options.browse ? botId : null
  openBotSettings(botId, 'tools')
}
