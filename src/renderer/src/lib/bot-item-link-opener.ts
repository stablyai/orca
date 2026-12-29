import type { BotDeepLink } from '#shared/bot-deep-link'

export type BotItemLinkTarget = BotDeepLink & { botItem: number }

let opener: ((link: BotItemLinkTarget) => void) | null = null

export function registerBotItemLinkOpener(fn: (link: BotItemLinkTarget) => void): void {
  opener = fn
}

/** Opens an `orca://bot/…?botItem=` link clicked in a chat, as one opened from outside Orca does. */
export function openBotItemLink(link: BotItemLinkTarget): void {
  opener?.(link)
}
