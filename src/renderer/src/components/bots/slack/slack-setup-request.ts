import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import {
  captureWorkspaceSelection,
  type WorkspaceSelection
} from '@/lib/workspace/ownership/active-workspace-host'
import type { Bot } from '../../../../../shared/bot-types'

type SlackSetupRequest = {
  key: number
  bot: Bot
  teamId?: string
  workspace?: WorkspaceSelection
}

let request: SlackSetupRequest | null = null
let opened = 0
type BrowserHandoff = {
  key: number
  cancel: () => void
  revealing: boolean
  released: boolean
}

let handoff: BrowserHandoff | null = null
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

export function openSlackSetup(bot: Bot, teamId?: string): number {
  handoff?.cancel()
  handoff = null
  const key = ++opened
  publish({ key, bot, teamId })
  return key
}

export function closeSlackSetup(key: number): void {
  if (request?.key === key) {
    handoff?.cancel()
    handoff = null
    publish(null)
  }
}

function releaseSlackSetup(key: number): void {
  if (handoff?.key === key && handoff.revealing) {
    handoff.released = true
  } else if (request?.key === key && !request.workspace) {
    closeSlackSetup(key)
  }
}

export function useOwnedSlackSetup(bot: Bot): (teamId?: string) => void {
  const owned = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (owned.current !== null) {
        releaseSlackSetup(owned.current)
      }
    },
    [bot.hostId, bot.id]
  )
  return (teamId) => {
    owned.current = openSlackSetup(bot, teamId)
  }
}

export function transferSlackSetupToBrowserWorkspace(
  key: number,
  opening: Promise<boolean>,
  cancel: () => void
): { beforeWorkspaceReveal: () => void } | void {
  const previous = request
  if (previous?.key !== key) {
    return
  }
  const pending: BrowserHandoff = {
    key,
    cancel,
    revealing: false,
    released: handoff?.released ?? false
  }
  handoff = pending
  const settle = (succeeded: boolean): void => {
    if (handoff !== pending) {
      return
    }
    handoff = null
    if (succeeded && pending.revealing) {
      publish({ ...previous, workspace: captureWorkspaceSelection(useAppStore.getState()) })
    } else if (pending.released && !previous.workspace) {
      closeSlackSetup(key)
    }
  }
  void opening.then(settle, () => settle(false))
  return {
    beforeWorkspaceReveal: () => {
      pending.revealing = true
    }
  }
}

export function useSlackSetupRequest(): SlackSetupRequest | null {
  return useSyncExternalStore(subscribe, () => request)
}
