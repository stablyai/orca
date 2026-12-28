// One computer's archived messages, read a page at a time while the Archive page is open, and deleting from them.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { onBotHostCameBack } from '@/lib/bot-host-link-read'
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
import type { OwnerMessageHost } from './owner-message-hosts'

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
  /** Whole bodies of cut previews, by archivedBodyKey, once read. */
  bodies: ReadonlyMap<string, string>
  readBody: (message: ArchivedOwnerMessage) => void
}

type ArchiveMethod =
  | 'ownerMessages.owner.archive'
  | 'ownerMessages.owner.archiveBody'
  | 'ownerMessages.owner.deleteArchived'

type ArchiveDeletion = { deleted: number; kept: string[] }

const archiveRpc = <T>(
  host: OwnerMessageHost,
  method: ArchiveMethod,
  params: unknown
): Promise<T> => callRuntimeRpc<T, ArchiveMethod>(host.target, method, params, { background: true })

type LoadedArchive = { messages: readonly ArchivedOwnerMessage[]; more: boolean }

/** The newest `wanted` messages, page after page, so what was closed meanwhile leaves no gap in them. */
async function readNewest(host: OwnerMessageHost, wanted: number): Promise<LoadedArchive> {
  const messages: ArchivedOwnerMessage[] = []
  for (;;) {
    const last = messages.at(-1)
    const page = await archiveRpc<OwnerMessageArchive>(host, 'ownerMessages.owner.archive', {
      limit: Math.min(OWNER_MESSAGE_ARCHIVE_PAGE, wanted - messages.length),
      before: last && { closedAt: last.closedAt, id: last.id }
    })
    messages.push(...page.messages)
    if (!page.truncated || page.messages.length === 0 || messages.length >= wanted) {
      return { messages, more: page.truncated }
    }
  }
}

/** A message cleared again after its question reopened holds other words, so its closing is part of the key. */
export const archivedBodyKey = ({ id, closedAt }: ArchivedOwnerMessage): string =>
  `${id}\u0000${closedAt}`

type GoneSource = OwnerMessageArchiveSource & {
  /** Answers their agents had not read: the delete left them. */
  kept: ReadonlySet<string>
}

/** One computer's archive; mount it anew for another. */
export function useOwnerMessageArchive(host: OwnerMessageHost): OwnerMessageArchiveView {
  const t = useTranslate()
  const [loaded, setLoaded] = useState<LoadedArchive | null>(null)
  const [failed, setFailed] = useState(false)
  // How many of the newest are read, and read again on a change.
  const [wanted, setWanted] = useState(OWNER_MESSAGE_ARCHIVE_PAGE)
  const [attempt, setAttempt] = useState(0)
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set())
  // Deleted here: a read that started earlier must not bring them back.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const [goneSources, setGoneSources] = useState<readonly GoneSource[]>([])
  const [bodies, setBodies] = useState<ReadonlyMap<string, string>>(new Map())

  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup clears the one refresh timer that later() re-arms.
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let reading = false
    let again = false
    const read = async (): Promise<void> => {
      // Joined into one more read after this one, so steady changes never keep a slow one from landing.
      if (reading) {
        again = true
        return
      }
      reading = true
      again = false
      try {
        const next = await readNewest(host, wanted)
        if (live) {
          setLoaded(next)
          setFailed(false)
        }
      } catch (error) {
        console.warn('Failed to read archived agent messages:', error)
        if (live) {
          setFailed(true)
        }
      }
      reading = false
      if (live && again) {
        void read()
      }
    }
    const later = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => void read(), REFRESH_DELAY_MS)
    }
    // Only a change notice can alter the archive; a window or host that was away may have missed one.
    const stopEvents = onOwnerMessagesChanged(later, host.hostId)
    const stopCameBack = onBotHostCameBack((hostId) => {
      if (hostId === host.hostId) {
        later()
      }
    })
    window.addEventListener('online', later)
    void read()
    return () => {
      live = false
      clearTimeout(timer)
      stopEvents()
      stopCameBack()
      window.removeEventListener('online', later)
    }
  }, [host, attempt, wanted])

  const loadedCount = loaded?.messages.length ?? 0
  const showOlder = useCallback(() => {
    setWanted(Math.min(loadedCount + OWNER_MESSAGE_ARCHIVE_PAGE, OWNER_MESSAGE_ARCHIVE_LIMIT_MAX))
    setAttempt((held) => held + 1)
  }, [loadedCount])

  const failDelete = useCallback(
    (error: unknown) =>
      void toast.error(
        t('activityInbox.archiveDeleteFailed', 'Could not delete from the archive.'),
        { description: errorMessage(error) }
      ),
    [t]
  )

  const tellKept = useCallback(
    (ids: readonly string[]) => {
      if (ids.length === 0) {
        return
      }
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
      void archiveRpc<ArchiveDeletion>(host, 'ownerMessages.owner.deleteArchived', {
        ids: [...ids]
      }).then(
        (result) => {
          // Neither deleted nor kept: its question reopened, and may be archived again later.
          if (result.deleted + result.kept.length >= ids.length) {
            setGone((held) => new Set([...held, ...ids.filter((id) => !result.kept.includes(id))]))
          }
          tellKept(result.kept)
          done()
        },
        (error: unknown) => {
          done()
          failDelete(error)
        }
      )
    },
    [failDelete, host, tellKept]
  )

  const removeSource = useCallback(
    (source: OwnerMessageArchiveSource) => {
      void archiveRpc<ArchiveDeletion>(host, 'ownerMessages.owner.deleteArchived', {
        worktreeId: source.worktreeId,
        closedAtMost: source.newestClosedAt
      }).then((result) => {
        setGoneSources((held) => [...held, { ...source, kept: new Set(result.kept) }])
        tellKept(result.kept)
      }, failDelete)
    },
    [failDelete, host, tellKept]
  )

  const readBody = useCallback(
    (message: ArchivedOwnerMessage) => {
      void archiveRpc<{ body: string | null }>(host, 'ownerMessages.owner.archiveBody', {
        id: message.id
      }).then(
        ({ body }) => {
          if (body !== null) {
            setBodies((held) => new Map(held).set(archivedBodyKey(message), body))
          }
        },
        (error: unknown) => console.warn('Failed to read an archived message:', error)
      )
    },
    [host]
  )

  const messages = useMemo(
    () =>
      loaded?.messages.filter(
        (message) =>
          !gone.has(message.id) &&
          !goneSources.some(
            (source) =>
              source.worktreeId === message.worktreeId &&
              message.closedAt <= source.newestClosedAt &&
              !source.kept.has(message.id)
          )
      ) ?? null,
    [loaded, gone, goneSources]
  )
  return {
    messages,
    truncated: loaded?.more ?? false,
    failed,
    canShowOlder: loadedCount < OWNER_MESSAGE_ARCHIVE_LIMIT_MAX,
    showingOlder: !failed && loadedCount < wanted,
    showOlder,
    retry: () => setAttempt((held) => held + 1),
    deleting,
    remove,
    removeSource,
    bodies,
    readBody
  }
}
