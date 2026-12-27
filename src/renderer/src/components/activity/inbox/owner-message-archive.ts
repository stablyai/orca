// The archived messages, read while the Archive page is open, and deleting from them.
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { ownBotHost } from '@/lib/bot-hosts'
import { onOwnerMessagesChanged } from '@/lib/owner-messages-changed-window-event'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  OWNER_MESSAGE_ARCHIVE_LIMIT_MAX,
  OWNER_MESSAGE_ARCHIVE_PAGE,
  type ArchivedOwnerMessage,
  type OwnerMessageArchive
} from '#shared/owner-messages/owner-message'
import { errorMessage } from '#shared/errors/error-message'

export type OwnerMessageArchiveView = {
  /** Null until a read answers. */
  messages: readonly ArchivedOwnerMessage[] | null
  truncated: boolean
  /** The latest read failed; an earlier answer stays listed. */
  failed: boolean
  canShowOlder: boolean
  showOlder: () => void
  retry: () => void
  deleting: ReadonlySet<string>
  remove: (ids: readonly string[]) => void
}

export function useOwnerMessageArchive(): OwnerMessageArchiveView {
  const t = useTranslate()
  const [limit, setLimit] = useState(OWNER_MESSAGE_ARCHIVE_PAGE)
  const [attempt, setAttempt] = useState(0)
  const [archive, setArchive] = useState<OwnerMessageArchive | null>(null)
  const [failed, setFailed] = useState(false)
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set())
  // Deleted here: a read that started earlier must not bring them back.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    // Only the newest read's answer counts, and none after the page closed.
    let latest: object | null = null
    const read = (): void => {
      const mine = {}
      latest = mine
      void callRuntimeRpc<OwnerMessageArchive>(
        ownBotHost().target,
        'ownerMessages.owner.archive',
        { limit },
        { background: true }
      ).then(
        (answer) => {
          if (mine === latest) {
            setArchive(answer)
            setFailed(false)
          }
        },
        (error: unknown) => {
          console.warn('Failed to read archived agent messages:', error)
          if (mine === latest) {
            setFailed(true)
          }
        }
      )
    }
    const stopEvents = onOwnerMessagesChanged(read, ownBotHost().hostId)
    window.addEventListener('focus', read)
    window.addEventListener('online', read)
    read()
    return () => {
      latest = null
      stopEvents()
      window.removeEventListener('focus', read)
      window.removeEventListener('online', read)
    }
  }, [limit, attempt])

  const remove = useCallback(
    (ids: readonly string[]) => {
      setDeleting((held) => new Set([...held, ...ids]))
      const done = (): void =>
        setDeleting((held) => new Set([...held].filter((id) => !ids.includes(id))))
      void callRuntimeRpc(ownBotHost().target, 'ownerMessages.owner.deleteArchived', {
        ids: [...ids]
      }).then(
        () => {
          setGone((held) => new Set([...held, ...ids]))
          done()
        },
        (error: unknown) => {
          done()
          toast.error(
            t('activityInbox.archiveDeleteFailed', 'Could not delete from the archive.'),
            {
              description: errorMessage(error)
            }
          )
        }
      )
    },
    [t]
  )

  return {
    messages: archive?.messages.filter((message) => !gone.has(message.id)) ?? null,
    truncated: archive?.truncated ?? false,
    failed,
    canShowOlder: limit < OWNER_MESSAGE_ARCHIVE_LIMIT_MAX,
    showOlder: () =>
      setLimit((held) =>
        Math.min(held + OWNER_MESSAGE_ARCHIVE_PAGE, OWNER_MESSAGE_ARCHIVE_LIMIT_MAX)
      ),
    retry: () => setAttempt((held) => held + 1),
    deleting,
    remove
  }
}
