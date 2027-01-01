import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

const storageKey = 'orca.botSidebarAppearance'
const changeEvent = 'orca:bot-sidebar-appearance'

export type BotSidebarAppearance = 'classic' | 'tree'

function classic(): BotSidebarAppearance {
  return 'classic'
}

function readAppearance(): BotSidebarAppearance {
  try {
    return localStorage.getItem(storageKey) === 'tree' ? 'tree' : 'classic'
  } catch {
    return classic()
  }
}

function subscribe(notify: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) {
      notify()
    }
  }
  window.addEventListener(changeEvent, notify)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(changeEvent, notify)
    window.removeEventListener('storage', onStorage)
  }
}

export function useBotSidebarAppearance(): BotSidebarAppearance {
  return useSyncExternalStore(subscribe, readAppearance, classic)
}

export function setBotSidebarAppearance(appearance: BotSidebarAppearance): void {
  try {
    localStorage.setItem(storageKey, appearance)
  } catch {
    toast.error(
      translate(
        'bots.appearance.saveFailed',
        'Could not save the bot sidebar appearance on this device.'
      )
    )
    return
  }
  window.dispatchEvent(new Event(changeEvent))
}
