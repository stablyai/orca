// The archived messages, read a page at a time while the Archive page is open, and deleting from them.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { ownBotHost } from '@/lib/bot-hosts'
import { onOwnerMessagesChanged } from '@/lib/owner-messages-changed-window-event'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  OWNER_MESSAGE_ARCHIVE_LIMIT_MAX,
  OWNER_MESSAGE_ARCHIVE_PAGE,
  type ArchivedOwnerMessage,
  type OwnerMessageArchive,
  type OwnerMessageArchiveSource
} from '#shared/owner-messages/owner-message'
import { errorMessage } from '#shared/errors/error-message'
import { withFirstPage, withOlderPage, type LoadedArchive } from './owner-message-archive-pages'

// Agents adding and clearing in a burst cost one read, not one each.
const REFRESH_DELAY_MS = 400

export type OwnerMessageArchiveView = {
  /** Null until a read answers. */
  messages: readonly ArchivedOwnerMessage[] | null
  truncated: boolean
  /** The latest read failed; an earlier answer stays listed. */
  failed: boolean
  canShowOlder: boolean
  showingOlder: boolean
  showOlder: () => void
  retry: () => void
  deleting: ReadonlySet<string>
  remove: (ids: readonly string[]) => void
  /** Deletes every message of a source closed by its newest one, loaded or not. */
  removeSource: (source: OwnerMessageArchiveSource) => void
  /** Whole bodies of cut previews, by id, once read. */
  bodies: ReadonlyMap<string, string>
  readBody: (id: string) => void
}

type ArchiveMethod =
  | 'ownerMessages.owner.archive'
  | 'ownerMessages.owner.archiveBody'
  | 'ownerMessages.owner.deleteArchived'

type ArchiveDeletion = { deleted: number; kept: string[] }

const archiveRpc = <T>(method: ArchiveMethod, params: unknown): Promise<T> =>
  callRuntimeRpc<T, ArchiveMethod>(ownBotHost().target, method, params, { background: true })

export function useOwnerMessageArchive(): OwnerMessageArchiveView {
  const t = useTranslate()
  const [loaded, setLoaded] = useState<LoadedArchive | null>(null)
  const [failed, setFailed] = useState(false)
  const [showingOlder, setShowingOlder] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set())
  // Deleted here: a read that started earlier must not bring them back.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const [goneSources, setGoneSources] = useState<readonly OwnerMessageArchiveSource[]>([])
  // Answers their agents have not read yet: the delete kept them.
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set())
  const [bodies, setBodies] = useState<ReadonlyMap<string, string>>(new Map())
  // Only the newest first-page read counts.
  const reads = useRef(0)

  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup clears the one refresh timer that later() re-arms.
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = (): void => {
      const mine = ++reads.current
      void archiveRpc<OwnerMessageArchive>('ownerMessages.owner.archive', {
        limit: OWNER_MESSAGE_ARCHIVE_PAGE
      }).then(
        (page) => {
          if (live && mine === reads.current) {
            setLoaded((held) => withFirstPage(held, page))
            setFailed(false)
          }
        },
        (error: unknown) => {
          console.warn('Failed to read archived agent messages:', error)
          if (live && mine === reads.current) {
            setFailed(true)
          }
        }
      )
    }
    const later = (): void => {
      clearTimeout(timer)
      timer = setTimeout(read, REFRESH_DELAY_MS)
    }
    // Only a change notice can alter the archive; a window that was offline may have missed one.
    const stopEvents = onOwnerMessagesChanged(later, ownBotHost().hostId)
    window.addEventListener('online', later)
    read()
    return () => {
      live = false
      clearTimeout(timer)
      stopEvents()
      window.removeEventListener('online', later)
    }
  }, [attempt])

  const showOlder = useCallback(() => {
    const last = loaded?.messages.at(-1)
    if (!loaded || !last || showingOlder) {
      return
    }
    setShowingOlder(true)
    void archiveRpc<OwnerMessageArchive>('ownerMessages.owner.archive', {
      limit: Math.min(
        OWNER_MESSAGE_ARCHIVE_PAGE,
        OWNER_MESSAGE_ARCHIVE_LIMIT_MAX - loaded.messages.length
      ),
      before: { closedAt: last.closedAt, id: last.id }
    })
      .then(
        (page) => setLoaded((held) => (held ? withOlderPage(held, page) : held)),
        (error: unknown) => {
          toast.error(t('activityInbox.archiveReadFailed', "Couldn't read the archive."), {
            description: errorMessage(error)
          })
        }
      )
      .finally(() => setShowingOlder(false))
  }, [loaded, showingOlder, t])

  const failDelete = useCallback(
    (error: unknown) =>
      void toast.error(
        t('activityInbox.archiveDeleteFailed', 'Could not delete from the archive.'),
        { description: errorMessage(error) }
      ),
    [t]
  )

  const keep = useCallback(
    (ids: readonly string[]) => {
      if (ids.length === 0) {
        return
      }
      setKept((held) => new Set([...held, ...ids]))
      toast.info(
        t(
          'activityInbox.archiveAnswerKept',
          'An answer its agent has not read yet stays until it does.'
        )
      )
    },
    [t]
  )

  const remove = useCallback(
    (ids: readonly string[]) => {
      setDeleting((held) => new Set([...held, ...ids]))
      const done = (): void =>
        setDeleting((held) => new Set([...held].filter((id) => !ids.includes(id))))
      void archiveRpc<ArchiveDeletion>('ownerMessages.owner.deleteArchived', {
        ids: [...ids]
      }).then(
        (result) => {
          setGone((held) => new Set([...held, ...ids.filter((id) => !result.kept.includes(id))]))
          keep(result.kept)
          done()
        },
        (error: unknown) => {
          done()
          failDelete(error)
        }
      )
    },
    [failDelete, keep]
  )

  const removeSource = useCallback(
    (source: OwnerMessageArchiveSource) => {
      void archiveRpc<ArchiveDeletion>('ownerMessages.owner.deleteArchived', {
        worktreeId: source.worktreeId,
        closedAtMost: source.newestClosedAt
      }).then((result) => {
        setGoneSources((held) => [...held, source])
        keep(result.kept)
      }, failDelete)
    },
    [failDelete, keep]
  )

  const readBody = useCallback((id: string) => {
    void archiveRpc<{ body: string | null }>('ownerMessages.owner.archiveBody', { id }).then(
      ({ body }) => {
        if (body !== null) {
          setBodies((held) => new Map(held).set(id, body))
        }
      },
      (error: unknown) => console.warn('Failed to read an archived message:', error)
    )
  }, [])

  const messages = useMemo(
    () =>
      loaded?.messages.filter(
        (message) =>
          kept.has(message.id) ||
          (!gone.has(message.id) &&
            !goneSources.some(
              (source) =>
                source.worktreeId === message.worktreeId &&
                message.closedAt <= source.newestClosedAt
            ))
      ) ?? null,
    [loaded, gone, goneSources, kept]
  )
  return {
    messages,
    truncated: loaded?.more ?? false,
    failed,
    canShowOlder: (loaded?.messages.length ?? 0) < OWNER_MESSAGE_ARCHIVE_LIMIT_MAX,
    showingOlder,
    showOlder,
    retry: () => setAttempt((held) => held + 1),
    deleting,
    remove,
    removeSource,
    bodies,
    readBody
  }
}
