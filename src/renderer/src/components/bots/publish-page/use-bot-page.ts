// A bot's public page as the current choices build it, or why it can't be built yet.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useStableBotRef } from '@/lib/bot-hosts'
import { buildBotPage } from '@/lib/bots/publish-page/bot-page-html'
import type { BotPageChoices } from '@/lib/bots/publish-page/bot-page-choices'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import { botTemplateText } from '#shared/bots/create/bot-template-text'
import { readBotPurpose } from '../create/use-bot-purposes'
import {
  botPageConnectors,
  botPageEmoji,
  readBotPageApps,
  readBotPageAutomations,
  readBotPageItems,
  readBotPagePicture
} from './bot-page-reads'

export type BotPagePart = 'purpose' | 'items' | 'automations' | 'services'

export type BotPage =
  | { kind: 'ready'; title: string; html: string }
  | { kind: 'empty' | 'loading' | 'offline' }
  | { kind: 'failed'; parts: BotPagePart[] }

type PageRead<T> = { kind: 'ready'; value: T } | { kind: 'loading' | 'offline' | 'failed' }

/** `read` (stable) run when `wanted`, and again for each `revision`; an answer it has stays while offline. */
function usePageRead<T>(
  read: () => Promise<T>,
  wanted: boolean,
  offline: boolean,
  revision: number
): PageRead<T> {
  const [landed, setLanded] = useState<{
    read: () => Promise<T>
    revision: number
    answer: PageRead<T>
  } | null>(null)
  useEffect(() => {
    if (!wanted || offline) {
      return
    }
    let live = true
    const land = (answer: PageRead<T>): void => {
      if (live) {
        setLanded({ read, revision, answer })
      }
    }
    read().then(
      (value) => land({ kind: 'ready', value }),
      (error: unknown) => {
        console.error('Failed to read for a bot page:', error)
        land({ kind: 'failed' })
      }
    )
    return () => {
      live = false
    }
  }, [read, wanted, offline, revision])
  const answer: PageRead<T> =
    landed?.read === read && landed.revision === revision ? landed.answer : { kind: 'loading' }
  return offline && answer.kind !== 'ready' ? { kind: 'offline' } : answer
}

const MADE_AT: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short'
}

const valueOf = <T>(read: PageRead<T>): T | null => (read.kind === 'ready' ? read.value : null)

/** `refresh` reads everything again and restamps the page. */
export function useBotPage(
  bot: Bot,
  choices: BotPageChoices
): { page: BotPage; refresh: () => void } {
  const t = useTranslate()
  const lang = useIntlLocale()
  const [made, setMade] = useState(() => ({ revision: 0, at: Date.now() }))
  const { revision } = made
  const ref = useStableBotRef(bot)
  const offline = useBotHostOffline(ref.hostId)
  const { avatar, avatarColor, avatarOutfit } = bot

  const picture = usePageRead(
    useCallback(
      () => readBotPagePicture({ ...ref, avatar, avatarColor, avatarOutfit }),
      [ref, avatar, avatarColor, avatarOutfit]
    ),
    choices.avatar,
    false,
    revision
  )
  const purpose = usePageRead(
    useCallback(() => readBotPurpose(ref), [ref]),
    choices.purpose,
    offline,
    revision
  )
  const items = usePageRead(
    useCallback(() => readBotPageItems(ref), [ref]),
    choices.counts || choices.itemTitles,
    offline,
    revision
  )
  const automations = usePageRead(
    useCallback(() => readBotPageAutomations(ref), [ref]),
    choices.automations,
    offline,
    revision
  )
  const apps = usePageRead(
    useCallback(() => readBotPageApps(ref), [ref]),
    choices.services,
    offline,
    revision
  )

  const page = useMemo((): BotPage => {
    if (!Object.values(choices).some(Boolean)) {
      return { kind: 'empty' }
    }
    const reads: { part: BotPagePart; read: PageRead<unknown> }[] = [
      ...(choices.purpose ? [{ part: 'purpose' as const, read: purpose }] : []),
      ...(choices.counts || choices.itemTitles ? [{ part: 'items' as const, read: items }] : []),
      ...(choices.automations ? [{ part: 'automations' as const, read: automations }] : []),
      ...(choices.services ? [{ part: 'services' as const, read: apps }] : [])
    ]
    if (reads.some(({ read }) => read.kind === 'offline')) {
      return { kind: 'offline' }
    }
    const failed = reads.filter(({ read }) => read.kind === 'failed')
    if (failed.length > 0) {
      return { kind: 'failed', parts: failed.map(({ part }) => part) }
    }
    if (
      reads.some(({ read }) => read.kind === 'loading') ||
      (choices.avatar && picture.kind === 'loading')
    ) {
      return { kind: 'loading' }
    }
    const purposeText = valueOf(purpose)
    const built = buildBotPage({
      lang,
      labels: {
        untitled: t('bots.publishPage.untitled', 'Bot page'),
        working: t('bots.publishPage.working', 'Working'),
        waiting: t('bots.items.status.waiting', 'Waiting'),
        needsYou: t('bots.items.status.needsYou', 'Needs you'),
        done: t('bots.items.status.done', 'Done'),
        itemTitles: t('bots.publishPage.itemTitles', 'Open items'),
        automations: t('bots.automations.title', 'Automations'),
        services: t('bots.publishPage.services', 'Connected services'),
        madeAt: t('bots.publishPage.madeAt', 'Page made')
      },
      name: choices.name ? bot.name : null,
      avatar: choices.avatar ? { src: valueOf(picture), emoji: botPageEmoji(bot.avatar) } : null,
      // A template's purpose is saved in English; it reads in the UI language until it is rewritten.
      purpose: choices.purpose && purposeText ? botTemplateText(purposeText, t) : null,
      counts: choices.counts ? (valueOf(items)?.counts ?? null) : null,
      itemTitles: choices.itemTitles ? (valueOf(items)?.openTitles ?? null) : null,
      automations: choices.automations ? valueOf(automations) : null,
      services: choices.services
        ? [...new Set([...botPageConnectors(bot), ...(valueOf(apps) ?? [])])]
        : null,
      madeAt: choices.madeAt
        ? {
            iso: new Date(made.at).toISOString(),
            text: uiDateTimeFormat(MADE_AT, lang).format(made.at)
          }
        : null
    })
    return { kind: 'ready', ...built }
  }, [apps, automations, bot, choices, items, lang, made.at, picture, purpose, t])

  return {
    page,
    refresh: () => setMade((current) => ({ revision: current.revision + 1, at: Date.now() }))
  }
}
