import { useSyncExternalStore } from 'react'
import type { Bot } from '../../../../../shared/bot-types'

type SlackSetupRequest = { key: number; bot: Bot; teamId?: string }

let request: SlackSetupRequest | null = null
let opened = 0
const listeners = new Set<() => void>()

function publish(next: SlackSetupRequest | null): void {
  request = next
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function openSlackSetup(bot: Bot, teamId?: string): void {
  publish({ key: ++opened, bot, teamId })
}

export function closeSlackSetup(key: number): void {
  if (request?.key === key) {
    publish(null)
  }
}

export function useSlackSetupRequest(): SlackSetupRequest | null {
  return useSyncExternalStore(subscribe, () => request)
}
