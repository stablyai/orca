import { useEffect, useRef, useSyncExternalStore } from 'react'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected,
  type WorkspaceSelection
} from '@/lib/workspace/ownership/active-workspace-host'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'

export type SetupBrowserHandoff = (
  opening: Promise<boolean>,
  cancel: () => void
) => { beforeWorkspaceReveal: () => void } | void

export type SetupMountRequest<TExtra extends Record<string, unknown>> = {
  key: number
  bot: Bot
  workspace?: WorkspaceSelection
} & TExtra

type BrowserHandoff = {
  key: number
  cancel: () => void
  revealing: boolean
  released: boolean
}

/** Shared app-root mount state so connector setup dialogs survive switching to a browser workspace tab. */
export function createConnectorSetupMount<TExtra extends Record<string, unknown>>() {
  type Request = SetupMountRequest<TExtra>
  let request: Request | null = null
  let handoff: BrowserHandoff | null = null
  let opened = 0
  const listeners = new Set<() => void>()

  const publish = (next: Request | null): void => {
    request = next
    for (const listener of listeners) {
      listener()
    }
  }
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  const open = (bot: Bot, extra: TExtra): number => {
    handoff?.cancel()
    handoff = null
    const key = ++opened
    publish({ key, bot, ...extra })
    return key
  }

  const close = (key: number): void => {
    if (request?.key === key) {
      handoff?.cancel()
      handoff = null
      publish(null)
    }
  }

  const release = (key: number): void => {
    if (handoff?.key === key && handoff.revealing) {
      handoff.released = true
    } else if (request?.key === key && !request.workspace) {
      close(key)
    }
  }

  const useOwned = (bot: Bot): ((extra: TExtra) => void) => {
    const owned = useRef<number | null>(null)
    useEffect(
      () => () => {
        if (owned.current !== null) {
          release(owned.current)
        }
      },
      [bot.hostId, bot.id]
    )
    return (extra) => {
      owned.current = open(bot, extra)
    }
  }

  const transferToBrowserWorkspace = (
    key: number,
    opening: Promise<boolean>,
    cancel: () => void
  ): { beforeWorkspaceReveal: () => void } | void => {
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
        close(key)
      }
    }
    void opening.then(settle, () => settle(false))
    return {
      beforeWorkspaceReveal: () => {
        pending.revealing = true
      }
    }
  }

  const read = (): Request | null => request
  const useRequest = (): Request | null => useSyncExternalStore(subscribe, read)

  return { open, close, useOwned, transferToBrowserWorkspace, useRequest }
}

export function ConnectorSetupWorkspaceGuard({
  requestKey,
  workspace,
  onLeave
}: {
  requestKey: number
  workspace: WorkspaceSelection
  onLeave: (key: number) => void
}): null {
  const stillHere = useAppStore(
    (state) => state.activeView === 'terminal' && isWorkspaceSelected(state, workspace)
  )
  useEffect(() => {
    if (!stillHere) {
      onLeave(requestKey)
    }
  }, [onLeave, requestKey, stillHere])
  return null
}
