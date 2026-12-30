import { readBotGroupHostListed, readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import {
  isBotHostListingHydrated,
  readBotHostListed,
  readBotHostListFailed,
  readBotHostState,
  readBots
} from '@/lib/bot-catalog-snapshot'
import { subscribeToBotLists } from '@/lib/bot-lists-read'
import { isSameBot } from '@/lib/bot-hosts'
import type { StartPageContactPick } from '@/lib/workspace/creation/start-page-contact-pick'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { useAppStore } from '@/store'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import { isPlainRecord } from '#shared/validation/plain-record'

const STORAGE_PREFIX = 'orca:startPageLastContact:v1:'

function storageKey(): string | null {
  const profileId = useAppStore.getState().activeOrcaProfileId
  return profileId ? STORAGE_PREFIX + profileId : null
}

function parsePick(raw: string): StartPageContactPick | null {
  const value: unknown = JSON.parse(raw)
  if (!isPlainRecord(value)) {
    return null
  }
  const { kind, id, name } = value
  const host = typeof value.hostId === 'string' ? parseRoutableExecutionHostId(value.hostId) : null
  return (kind === 'bot' || kind === 'group') &&
    typeof id === 'string' &&
    typeof name === 'string' &&
    host &&
    host.kind !== 'ssh'
    ? { kind, hostId: host.id, id, name }
    : null
}

/** The bot or group the last chat without a project went to; null after one with an agent. */
export function readLastStartPageContact(): StartPageContactPick | null {
  try {
    const key = storageKey()
    const raw = key && localStorage.getItem(key)
    return raw ? parsePick(raw) : null
  } catch {
    return null
  }
}

let lastSend = 0
let lastSaved = 0

/** For a send: saves who it went to, or null for an agent, once that chat has started. */
export function lastStartPageContactSaver(contact: StartPageContactPick | null): () => void {
  // The profile can change, or a later send can finish, while this one is on its way.
  const key = storageKey()
  const send = ++lastSend
  return () => {
    if (!key || send < lastSaved) {
      return
    }
    lastSaved = send
    try {
      if (contact) {
        const { kind, hostId, id, name } = contact
        localStorage.setItem(key, JSON.stringify({ kind, hostId, id, name }))
      } else {
        localStorage.removeItem(key)
      }
    } catch {
      // Without storage, New Chat only opens on the default agent.
    }
  }
}

const environmentIdOf = ({ hostId }: StartPageContactPick): string | null => {
  const host = parseRoutableExecutionHostId(hostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}

/** `waiting` until its computer says; a server read in an earlier run lists as offline until checked. */
export type StartPageContactStanding = 'here' | 'waiting' | 'away'

export function readStartPageContactStanding(pick: StartPageContactPick): StartPageContactStanding {
  const state = readBotHostState(pick.hostId)
  if (state === null) {
    return isBotHostListingHydrated() ? 'away' : 'waiting'
  }
  if (state === 'offline') {
    const environmentId = environmentIdOf(pick)
    const checking =
      environmentId !== null &&
      runtimeHostConnectionStateForEntry(readRuntimeHostStatusEntry(environmentId)) === 'checking'
    return checking ? 'waiting' : 'away'
  }
  if (state !== 'live') {
    return state === 'connecting' ? 'waiting' : 'away'
  }
  // A list kept from an earlier run may still name one that is gone.
  if (pick.kind === 'group') {
    if (!readBotGroupHostListed(pick.hostId)) {
      return 'waiting'
    }
    return readBotGroups().some((group) => isSameBot(group, pick)) ? 'here' : 'away'
  }
  if (!readBotHostListed(pick.hostId)) {
    return readBotHostListFailed(pick.hostId) ? 'away' : 'waiting'
  }
  const bot = readBots().find((candidate) => isSameBot(candidate, pick))
  return bot && !bot.paused ? 'here' : 'away'
}

export function subscribeToStartPageContactStanding(
  pick: StartPageContactPick,
  listener: () => void
): () => void {
  const stops = [
    subscribeToBotLists(listener),
    appRuntimeStatusSubscriptions().subscribeConnection(environmentIdOf(pick), listener)
  ]
  return () => stops.forEach((stop) => stop())
}
