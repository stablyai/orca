// What each bot's public page shows, as its owner last chose on this computer.
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import {
  readFileViewPreference,
  writeFileViewPreference
} from '@/lib/editor/appearance/file-view-preference-storage'

const CHOICES_KEY = 'orca.bots.publishedPageChoices'

export type BotPageChoices = {
  name: boolean
  avatar: boolean
  purpose: boolean
  counts: boolean
  madeAt: boolean
  itemTitles: boolean
  automations: boolean
  services: boolean
}

const DEFAULT_CHOICES: BotPageChoices = {
  name: true,
  avatar: true,
  purpose: true,
  counts: true,
  madeAt: true,
  itemTitles: false,
  automations: false,
  services: false
}

export function readBotPageChoices(bot: BotRef): BotPageChoices {
  const stored = readFileViewPreference(CHOICES_KEY, botRefKey(bot))
  const saved = new Map<string, unknown>(
    typeof stored === 'object' && stored !== null ? Object.entries(stored) : []
  )
  const kept = (id: keyof BotPageChoices): boolean => {
    const value = saved.get(id)
    return typeof value === 'boolean' ? value : DEFAULT_CHOICES[id]
  }
  return {
    name: kept('name'),
    avatar: kept('avatar'),
    purpose: kept('purpose'),
    counts: kept('counts'),
    madeAt: kept('madeAt'),
    itemTitles: kept('itemTitles'),
    automations: kept('automations'),
    services: kept('services')
  }
}

export function saveBotPageChoices(bot: BotRef, choices: BotPageChoices): void {
  writeFileViewPreference(CHOICES_KEY, botRefKey(bot), choices)
}
