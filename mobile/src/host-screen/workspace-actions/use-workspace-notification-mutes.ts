import { useCallback, useEffect, useRef, useState } from 'react'
import { beginPress } from '#shared/concurrency/newest-press'
import { translate } from '../../i18n/mobile-i18n'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { isAnswerLost } from '../../transport/rpc/host-answer-lost'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import {
  workspaceNotificationMuteSet,
  workspaceNotificationMutesRead,
  workspaceNotificationMutesWrite
} from './workspace-row-menu-operations'

type Mutes = Readonly<Record<string, boolean>>

async function readMutes(client: RpcClient): Promise<Mutes | null> {
  return workspaceNotificationMutesRead.interpret(
    await workspaceNotificationMutesRead.request(client)
  )
}

/** Saves one workspace's mute; resolves to every mute the host then keeps, when it tells. */
async function saveMute(
  client: RpcClient,
  worktreeId: string,
  muted: boolean
): Promise<Mutes | null> {
  // Prefer the host's atomic per-worktree mute RPC so concurrent toggles on desktop are never overwritten.
  try {
    return workspaceNotificationMuteSet.interpret(
      await workspaceNotificationMuteSet.request(client, { worktreeId, muted })
    )
  } catch (error) {
    if (
      !(error instanceof RpcRefusedError) ||
      !isMobileMethodUnavailableError(error.code, error.message)
    ) {
      throw error
    }
  }
  // Fall back to read-modify-write only on older hosts that lack or refuse ui.setWorkspaceNotificationMuted.
  const fresh = await readMutes(client).catch((error: unknown) => {
    // Nothing was written yet, so a lost answer here leaves no doubt.
    throw isAnswerLost(error) ? new Error('mutes_unread') : error
  })
  if (!fresh) {
    throw new RpcRefusedError('mutes_not_kept', 'This desktop keeps no mutes')
  }
  // As desktop: only a mute is kept; unmuting drops the key.
  const next = { ...fresh }
  if (muted) {
    next[worktreeId] = true
  } else {
    delete next[worktreeId]
  }
  workspaceNotificationMutesWrite.interpret(
    await workspaceNotificationMutesWrite.request(client, { notificationsMutedByWorktree: next })
  )
  return next
}

function muteFailureText(error: unknown): string {
  if (isAnswerLost(error)) {
    return translate(
      'hostScreen.hostScreenOverlays.muteUnconfirmed',
      'Orca couldn’t confirm that your notification change was saved.'
    )
  }
  return error instanceof RpcRefusedError
    ? translate('hostScreen.viewSettings.desktopRejected', 'The desktop did not take that change.')
    : translate('common.loadError.unreachable', "Couldn't reach your computer. Try again.")
}

/** The paired desktop's per-workspace notification mutes, the map its own row menu toggles. Null: a
 *  desktop too old to keep them (or not read yet), so the phone offers no Mute. */
export function useWorkspaceNotificationMutes(args: {
  hostId: string | undefined
  client: RpcClient | null
  connState: ConnectionState
  /** Read each time a row menu opens, for the label. */
  menuOpen: boolean
  setMuteError: (message: string) => void
}) {
  const { hostId, client, connState, menuOpen, setMuteError } = args
  // Kept with the client it was read from, so another host's map is never shown.
  const [read, setRead] = useState<{ client: RpcClient; mutes: Mutes | null } | null>(null)
  const mutes = read && read.client === client ? read.mutes : null
  // Each toggle reads then replaces the whole map, so toggles run one after another.
  const queueRef = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    if (!menuOpen || !client || connState !== 'connected') {
      return
    }
    let current = true
    void readMutes(client)
      .then((value) => {
        if (current) {
          setRead({ client, mutes: value })
        }
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [client, connState, menuOpen])

  const setMuted = useCallback(
    (worktreeId: string, muted: boolean) => {
      if (!client) {
        return
      }
      // A retry must not show the previous mute's error again.
      setMuteError('')
      const isNewest = beginPress(JSON.stringify(['mute', hostId, worktreeId]))
      queueRef.current = queueRef.current
        .then(async () => {
          const saved = await saveMute(client, worktreeId, muted)
          if (saved) {
            setRead({ client, mutes: saved })
          }
        })
        .catch((error: unknown) => {
          if (isNewest()) {
            setMuteError(muteFailureText(error))
          }
        })
    },
    [hostId, client, setMuteError]
  )

  return { mutes, setMuted }
}
