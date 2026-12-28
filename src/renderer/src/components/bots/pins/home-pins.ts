import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import {
  parseBotOpenTarget,
  type BotOpenFileTarget
} from '#shared/window-ownership/bot-open-request'

type FilePin = Pick<BotOpenFileTarget, 'path' | 'line' | 'column'>
export type HomePin = { sessionId: string; messageId: string; title: string } | FilePin

export function filePin(path: unknown, line?: unknown, column?: unknown): FilePin | null {
  const target = parseBotOpenTarget({ kind: 'file', confined: false, path, line, column })
  if (target?.kind !== 'file') {
    return null
  }
  return { path: target.path, line: target.line, column: target.column }
}

export function homePinsKey(
  profile: string,
  bot: Pick<Bot, 'hostId' | 'id' | 'folderWorkspaceId'>
): string {
  return `orca.bot-message-pins.v1.${JSON.stringify([profile, bot.hostId, bot.id, bot.folderWorkspaceId])}`
}

export function useHomePinsKey(bot: Bot | null): string | null {
  const profile = useAppStoreKey('activeOrcaProfileId')
  return profile && bot ? homePinsKey(profile, bot) : null
}

export function pinId(pin: HomePin): string {
  if ('path' in pin) {
    return JSON.stringify([pin.path, pin.line, pin.column])
  }
  return JSON.stringify([pin.sessionId, pin.messageId])
}

function parsePin(value: unknown): HomePin | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  if ('path' in value) {
    return filePin(
      value.path,
      'line' in value ? value.line : undefined,
      'column' in value ? value.column : undefined
    )
  }
  if (!('title' in value) || typeof value.title !== 'string') {
    return null
  }
  if (
    'sessionId' in value &&
    typeof value.sessionId === 'string' &&
    value.sessionId &&
    'messageId' in value &&
    typeof value.messageId === 'string' &&
    value.messageId
  ) {
    return {
      sessionId: value.sessionId,
      messageId: value.messageId,
      title: value.title.slice(0, 100)
    }
  }
  return null
}

export function decodePins(raw: string): HomePin[] {
  const entries: unknown = JSON.parse(raw)
  if (!Array.isArray(entries)) {
    throw new Error(translate('bots.homePins.readError', 'Could not read pinned items.'))
  }
  const pins = new Map<string, HomePin>()
  for (const value of entries) {
    const pin = parsePin(value)
    if (pin) {
      pins.set(pinId(pin), pin)
    }
  }
  return [...pins.values()]
}

const changed = new EventTarget()
function snapshot(key: string): string | null {
  try {
    return window.localStorage.getItem(key) ?? '[]'
  } catch {
    return null
  }
}

export function useHomePins(key: string | null): HomePin[] | null {
  const subscribe = useCallback(
    (refresh: () => void) => {
      if (!key) {
        return () => {}
      }
      function storage(event: StorageEvent): void {
        if (event.key === key || event.key === null) {
          refresh()
        }
      }
      changed.addEventListener(key, refresh)
      window.addEventListener('storage', storage)
      return () => {
        changed.removeEventListener(key, refresh)
        window.removeEventListener('storage', storage)
      }
    },
    [key]
  )
  const raw = useSyncExternalStore(subscribe, () => (key ? snapshot(key) : null))
  return useMemo(() => {
    try {
      return raw === null ? null : decodePins(raw)
    } catch {
      return null
    }
  }, [raw])
}

export async function savePin(key: string, pin: HomePin, remove = false): Promise<boolean> {
  try {
    // Serialize the entire read-modify-write across Home and detached chat windows.
    return await navigator.locks.request(key, () => {
      const raw = snapshot(key)
      if (raw === null) {
        throw new Error(translate('bots.homePins.readError', 'Could not read pinned items.'))
      }
      const next = decodePins(raw).filter((row) => pinId(row) !== pinId(pin))
      if (!remove) {
        next.unshift(pin)
      }
      window.localStorage.setItem(key, JSON.stringify(next))
      changed.dispatchEvent(new Event(key))
      return true
    })
  } catch {
    toast.error(
      translate('bots.homePins.storageError', 'Couldn’t save pinned items on this computer.')
    )
    return false
  }
}
