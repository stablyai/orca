import type { GlobalShortcutStatus } from '../../shared/global-shortcuts/global-shortcut-status'
import type { KeybindingActionId } from '../../shared/keybindings/types'
import { publishGlobalShortcutStatus, sendGlobalShortcutEdge } from './global-shortcut-ipc'
import {
  PortalDeclinedError,
  PortalGlobalShortcutsSession,
  PortalUnavailableError
} from './portal-global-shortcuts-session'
import { toXdgShortcutTrigger } from './xdg-shortcut-trigger'

// Matches desktopName in package.json, so the desktop files the shortcuts under Orca.
const APP_ID = 'orca-ide'

export type GlobalShortcutRegistration = {
  actionId: KeybindingActionId
  /** Shown in the desktop's shortcut settings. */
  description: string
  /** The Linux Orca keybinding, suggested once when the desktop first sees the shortcut. */
  binding: string | undefined
}

type Entry = { description: string; preferredTrigger: string; status: GlobalShortcutStatus }

const entries = new Map<KeybindingActionId, Entry>()
const pressed = new Set<KeybindingActionId>()
let session: PortalGlobalShortcutsSession | null = null
let sessionGeneration = 0
let syncQueue: Promise<void> = Promise.resolve()
// One rebind after the portal drops a bound session; a second drop in a row is reported.
let rebindAfterClose = false

// Ids the desktop stores; derived from the action so they never change.
const portalShortcutId = (actionId: KeybindingActionId): string => actionId.replaceAll('.', '-')

function actionIdForPortalId(portalId: string): KeybindingActionId | undefined {
  return [...entries.keys()].find((actionId) => portalShortcutId(actionId) === portalId)
}

function setStatus(actionId: KeybindingActionId, entry: Entry, status: GlobalShortcutStatus): void {
  entry.status = status
  publishGlobalShortcutStatus(actionId, status)
}

function setAllStatuses(status: GlobalShortcutStatus): void {
  for (const [actionId, entry] of entries) {
    setStatus(actionId, entry, status)
  }
}

function closeSession(): void {
  sessionGeneration++
  // The session's Deactivated signals die with it, so close any press it left open.
  for (const actionId of pressed) {
    sendGlobalShortcutEdge(actionId, 'release')
  }
  pressed.clear()
  session?.close()
  session = null
}

function onSessionClosed(generation: number, reason: string): void {
  if (generation !== sessionGeneration) {
    return
  }
  console.warn('[global-shortcuts] Portal session ended:', reason)
  if (rebindAfterClose) {
    rebindAfterClose = false
    setAllStatuses({ state: 'registering' })
    scheduleSync()
    return
  }
  closeSession()
  setAllStatuses({ state: 'failed' })
}

async function sync(generation: number): Promise<void> {
  const bindable = [...entries]
  if (bindable.length === 0) {
    return
  }
  try {
    const opened = await PortalGlobalShortcutsSession.open(APP_ID, {
      onActivated: (portalId) => {
        const actionId = actionIdForPortalId(portalId)
        if (actionId) {
          pressed.add(actionId)
          sendGlobalShortcutEdge(actionId, 'press')
        }
      },
      onDeactivated: (portalId) => {
        const actionId = actionIdForPortalId(portalId)
        if (actionId && pressed.delete(actionId)) {
          sendGlobalShortcutEdge(actionId, 'release')
        }
      },
      onTriggerChanged: (portalId, trigger) => {
        const actionId = actionIdForPortalId(portalId)
        const entry = actionId ? entries.get(actionId) : undefined
        if (actionId && entry?.status.state === 'registered') {
          setStatus(actionId, entry, { ...entry.status, trigger })
        }
      },
      onClosed: (reason) => onSessionClosed(generation, reason)
    })
    if (generation !== sessionGeneration) {
      opened.close()
      return
    }
    session = opened
    const assigned = await opened.bind(
      bindable.map(([actionId, entry]) => ({
        id: portalShortcutId(actionId),
        description: entry.description,
        preferredTrigger: entry.preferredTrigger
      }))
    )
    if (generation !== sessionGeneration) {
      return
    }
    rebindAfterClose = true
    for (const [actionId, entry] of bindable) {
      if (entries.get(actionId) !== entry) {
        continue
      }
      const trigger = assigned.get(portalShortcutId(actionId))
      setStatus(
        actionId,
        entry,
        trigger === undefined
          ? { state: 'declined' }
          : { state: 'registered', trigger, canConfigure: opened.canConfigure }
      )
    }
  } catch (error) {
    if (generation !== sessionGeneration) {
      return
    }
    console.warn('[global-shortcuts] Could not bind shortcuts:', error)
    closeSession()
    setAllStatuses(
      error instanceof PortalUnavailableError
        ? { state: 'no-portal' }
        : error instanceof PortalDeclinedError
          ? { state: 'declined' }
          : { state: 'failed' }
    )
  }
}

// Every list change binds the complete list in a fresh session: unbinding inside a live session makes KDE drop the key.
function scheduleSync(): void {
  // Closing first also ends a bind still waiting on the desktop's dialog.
  closeSession()
  const generation = sessionGeneration
  syncQueue = syncQueue
    .then(() => (generation === sessionGeneration ? sync(generation) : undefined))
    .catch((error: unknown) => console.warn('[global-shortcuts] Could not bind shortcuts:', error))
}

/** Hands a shortcut to the desktop (Linux, xdg-desktop-portal GlobalShortcuts); returns its unregister. */
export function registerGlobalShortcut(registration: GlobalShortcutRegistration): () => void {
  const { actionId } = registration
  if (entries.has(actionId)) {
    throw new Error(`Global shortcut ${actionId} is already registered`)
  }
  const entry: Entry = {
    description: registration.description,
    preferredTrigger: registration.binding
      ? (toXdgShortcutTrigger(registration.binding) ?? '')
      : '',
    status: { state: 'registering' }
  }
  entries.set(actionId, entry)
  setStatus(actionId, entry, entry.status)
  scheduleSync()
  return () => {
    if (entries.get(actionId) !== entry) {
      return
    }
    entries.delete(actionId)
    publishGlobalShortcutStatus(actionId, { state: 'off' })
    scheduleSync()
  }
}

export function getGlobalShortcutStatus(actionId: KeybindingActionId): GlobalShortcutStatus {
  return entries.get(actionId)?.status ?? { state: 'off' }
}

/** Opens the desktop's settings for Orca's shortcuts; false when the portal can't. */
export async function configureGlobalShortcuts(): Promise<boolean> {
  if (!session?.canConfigure) {
    return false
  }
  try {
    await session.configure()
    return true
  } catch (error) {
    console.warn('[global-shortcuts] Could not open the desktop shortcut settings:', error)
    return false
  }
}
