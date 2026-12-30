// Where a bot's settings view stands in each of its two hosts: the bot's right panel and Settings › Bots.
import { useSyncExternalStore } from 'react'
import { translate } from '@/i18n/i18n'
import type { BotRef } from '@/lib/bot-hosts'
import type { BotWorkTopic } from '#shared/bots/settings/bot-work-intro'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

/** One drill-in of the view; the root has none. */
export type BotSettingsPage =
  | 'agent'
  | 'permissions'
  | 'computer'
  | 'look-around'
  | 'tidy-up'
  | 'soul'
  | 'memory'
  | 'temp-files'
  | 'connectors'
  | 'who-can-ask'
  | 'tools'
  | 'skills'
  | 'sharing'

export type BotSettingsHost = 'panel' | 'page'

/**
 * The bot a settings view names. Ids are random per host but can match across two, so a paired
 * server's bot carries its host; this computer's stays its bare id.
 */
export function botSettingsKey(bot: BotRef): string {
  return bot.hostId === LOCAL_EXECUTION_HOST_ID ? bot.id : `${bot.id}@${bot.hostId}`
}

/** The bot the host shows; `page` null is the root. `memoryTab` opens Memory on its History. */
export type BotSettingsPlace = {
  botKey: string
  page: BotSettingsPage | null
  memoryTab?: 'history'
  /** The root's row on how the bot works to light up, as a link named it. */
  lit?: BotWorkTopic
}

// As long as settings-target-highlight fades.
const LIT_MS = 3_000

let places: Record<BotSettingsHost, BotSettingsPlace | null> = { panel: null, page: null }
const listeners = createListenerSet()

/** Shows `place` in `host`; null closes the panel's view, or returns Settings to the Bots list. */
export function setBotSettingsPlace(host: BotSettingsHost, place: BotSettingsPlace | null): void {
  places = { ...places, [host]: place }
  listeners.notify()
  if (place?.lit) {
    setTimeout(() => {
      if (places[host] === place) {
        setBotSettingsPlace(host, { ...place, lit: undefined })
      }
    }, LIT_MS)
  }
}

export function readBotSettingsPlace(host: BotSettingsHost): BotSettingsPlace | null {
  return places[host]
}

/** The place `host` shows for this bot; null when it shows another bot or none. */
export function useBotSettingsPlace(host: BotSettingsHost, bot: BotRef): BotSettingsPlace | null {
  const place = useSyncExternalStore(listeners.subscribe, () => places[host])
  return place?.botKey === botSettingsKey(bot) ? place : null
}

/** The place whose row is lit now, in either host; a new link makes a new one. */
export function useLitBotWorkPlace(bot: BotRef): BotSettingsPlace | null {
  const panel = useBotSettingsPlace('panel', bot)
  const page = useBotSettingsPlace('page', bot)
  return panel?.lit ? panel : page?.lit ? page : null
}

let askPanel: (() => Promise<boolean>) | null = null

/** The shown panel's question before its open page is left. */
export function registerBotSettingsPanelLeave(ask: () => Promise<boolean>): () => void {
  askPanel = ask
  return () => {
    if (askPanel === ask) {
      askPanel = null
    }
  }
}

/** Runs `leave` once the panel's open page may go, such as Soul with an edit it would lose; false
 *  when the person stays. */
export async function leaveBotSettingsPanelThen(leave: () => void): Promise<boolean> {
  if (askPanel && !(await askPanel())) {
    return false
  }
  leave()
  return true
}

export function botSettingsPageTitle(page: BotSettingsPage): string {
  switch (page) {
    case 'agent':
      return translate('bots.settingsView.agent', 'Agent and model')
    case 'permissions':
      return translate('settings.bots.permissions', 'Permissions')
    case 'computer':
      return translate('bots.settingsView.computer', 'Computer')
    case 'look-around':
      return translate('settings.bots.lookAround.title', 'Look around')
    case 'tidy-up':
      return translate('settings.bots.tidyUp.title', 'Memory upkeep')
    case 'soul':
      return translate('settings.bots.soul', 'Soul')
    case 'memory':
      return translate('settings.bots.memory', 'Memory')
    case 'temp-files':
      return translate('bots.settingsView.tempFiles.title', 'Temporary folder & clean-up')
    case 'connectors':
      return translate('settings.bots.connectors', 'Connectors')
    case 'who-can-ask':
      return translate('bots.settingsView.whoCanAsk', 'Who can ask')
    case 'tools':
      return translate('settings.bots.tools.title', 'Tools')
    case 'skills':
      return translate('settings.bots.skills.title', 'Skills')
    case 'sharing':
      return translate('bots.settingsView.sharing', 'Sharing')
  }
}
