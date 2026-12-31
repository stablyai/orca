// A view-only bot's page as its owner's computer answers it: read on open, when that computer comes
// back, each minute the window shows, and on Refresh. A page once read stays up while a later read fails.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useBotHostDown, type BotHostDown } from '@/lib/bot-host-views'
import type { BotRef } from '@/lib/bot-hosts'
import { publishViewOnlyRow, readBotSharePage } from '@/lib/view-only-bot-row'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { BotSharePage } from '#shared/bots/sharing/bot-share-page'
import { SHARED_BOT_HOST_ERRORS } from '#shared/bots/shared-with-me/shared-bot-hosts'

const REFRESH_MS = 60_000

/** Why the page can't be read now: access was taken back, the owner's computer is away or still being
 *  reached, or the read failed. */
export type BotSharePageTrouble = 'removed' | Exclude<BotHostDown, null> | 'failed' | null

export type BotSharePageRead = {
  page: BotSharePage | null
  trouble: BotSharePageTrouble
  reading: boolean
  refresh: () => void
}

/** The host no longer has this person on the bot, or no longer has the bot. */
function isRemoved(error: unknown): boolean {
  if (!(error instanceof RuntimeRpcCallError)) {
    return false
  }
  const gone = ['bot_not_found', 'unauthorized', SHARED_BOT_HOST_ERRORS.unshared]
  return gone.includes(error.code) || gone.includes(error.response.error.message)
}

export function useBotSharePage({ hostId, id }: BotRef): BotSharePageRead {
  const listed = useSharedBotHostOf(hostId) !== null
  const down = useBotHostDown(hostId)
  const [page, setPage] = useState<BotSharePage | null>(null)
  const [failure, setFailure] = useState<'removed' | 'failed' | null>(null)
  const [reading, setReading] = useState(false)
  const readNow = useRef<(() => void) | null>(null)
  // A share that comes back is as removed until its page is read again.
  if (!listed && failure !== 'removed') {
    setFailure('removed')
  }
  const reachable = listed && down === null
  useEffect(() => {
    if (!reachable) {
      return undefined
    }
    let abort = new AbortController()
    const read = (background: boolean): void => {
      abort.abort()
      abort = new AbortController()
      const { signal } = abort
      // Only the newest read answers.
      const land = (settle: () => void): void => {
        if (!signal.aborted) {
          settle()
          setReading(false)
        }
      }
      setReading(true)
      void readBotSharePage({ hostId, id }, { signal, background }).then(
        (next) =>
          land(() => {
            setPage(next)
            setFailure(null)
            publishViewOnlyRow(hostId, next)
          }),
        (error: unknown) =>
          land(() => {
            // Once removed, only a page that is read brings it back.
            setFailure((now) => (now === 'removed' || isRemoved(error) ? 'removed' : 'failed'))
          })
      )
    }
    let opened = false
    const stop = installWindowVisibilityInterval({
      run: () => {
        read(opened)
        opened = true
      },
      intervalMs: REFRESH_MS,
      slowWhileUnfocused: true
    })
    readNow.current = () => read(false)
    return () => {
      stop()
      abort.abort()
      readNow.current = null
      setReading(false)
    }
  }, [hostId, id, reachable])
  const refresh = useCallback(() => readNow.current?.(), [])
  // Once refused, the page stays gone though the host can't be reached afterwards.
  const removed = !listed || failure === 'removed'
  return { page, trouble: removed ? 'removed' : (down ?? failure), reading, refresh }
}
