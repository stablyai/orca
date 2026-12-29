import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { botHostGeneration, onBotHostCameBack } from '@/lib/bot-host-link-read'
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
import type { OwnerMessageHost } from '@/lib/owner-messages/owner-message-hosts'

const REFRESH_DELAY_MS = 400

export type OwnerMessageArchiveView = {
  messages: readonly ArchivedOwnerMessage[] | null
  truncated: boolean
  failed: boolean
  canShowOlder: boolean
  showingOlder: boolean
  showOlder: () => void
  retry: () => void
  deleting: ReadonlySet<string>
  remove: (messages: readonly ArchivedOwnerMessage[]) => void
  removeSource: (source: OwnerMessageArchiveSource) => void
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

const readPage = (host: OwnerMessageHost, before?: ArchivedOwnerMessage) =>
  archiveRpc<OwnerMessageArchive>(host, 'ownerMessages.owner.archive', {
    limit: OWNER_MESSAGE_ARCHIVE_PAGE,
    before: before && { closedAt: before.closedAt, id: before.id }
  })

async function readLoaded(host: OwnerMessageHost, wanted: number): Promise<LoadedArchive> {
  const messages: ArchivedOwnerMessage[] = []
  const seen = new Set<string>()
  let more = true
  while (more && (messages.length === 0 || messages.length < wanted)) {
    const page = await readPage(host, messages.at(-1))
    for (const message of page.messages) {
      if (!seen.has(message.id)) {
        seen.add(message.id)
        messages.push(message)
      }
    }
    more = page.truncated && page.messages.length > 0
  }
  return { messages, more }
}

export const archivedBodyKey = ({ id, closedAt }: ArchivedOwnerMessage): string =>
  `${id}\u0000${closedAt}`

type GoneSource = OwnerMessageArchiveSource & { kept: ReadonlySet<string> }

export function useOwnerMessageArchive(host: OwnerMessageHost): OwnerMessageArchiveView {
  const t = useTranslate()
  const [loaded, setLoaded] = useState<LoadedArchive | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [showingOlder, setShowingOlder] = useState(false)
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(new Set())
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const [goneSources, setGoneSources] = useState<readonly GoneSource[]>([])
  const [bodies, setBodies] = useState<ReadonlyMap<string, string>>(new Map())
  const wanted = useRef(OWNER_MESSAGE_ARCHIVE_PAGE)

  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup clears the one refresh timer that later() re-arms.
  useEffect(() => {
    wanted.current = OWNER_MESSAGE_ARCHIVE_PAGE
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let reading = false
    let again = false
    const read = async (): Promise<void> => {
      if (reading) {
        again = true
        return
      }
      reading = true
      again = false
      const generation = botHostGeneration(host.hostId)
      try {
        const archive = await readLoaded(host, wanted.current)
        if (live && generation === botHostGeneration(host.hostId)) {
          setLoaded(archive)
          setFailed(false)
        } else {
          again = live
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
  }, [host, attempt])

  const loadedCount = loaded?.messages.length ?? 0
  const oldest = loaded?.messages.at(-1)
  const showOlder = useCallback(() => {
    if (!oldest) {
      return
    }
    setShowingOlder(true)
    void readPage(host, oldest)
      .then(
        (page) => {
          wanted.current = loadedCount + page.messages.length
          setLoaded((held) => {
            const last = held?.messages.at(-1)
            if (!held || last?.id !== oldest.id || last.closedAt !== oldest.closedAt) {
              return held
            }
            const ids = new Set(held.messages.map((message) => message.id))
            const messages = [...held.messages, ...page.messages.filter((m) => !ids.has(m.id))]
            return { messages, more: page.truncated }
          })
        },
        (error: unknown) =>
          void toast.error(t('activityInbox.archiveReadFailed', "Couldn't read the archive."), {
            description: errorMessage(error)
          })
      )
      .finally(() => setShowingOlder(false))
  }, [host, loadedCount, oldest, t])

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
    (picked: readonly ArchivedOwnerMessage[]) => {
      const ids = picked.map((message) => message.id)
      setDeleting((held) => new Set([...held, ...ids]))
      const done = (): void =>
        setDeleting((held) => new Set([...held].filter((id) => !ids.includes(id))))
      void archiveRpc<ArchiveDeletion>(host, 'ownerMessages.owner.deleteArchived', {
        messages: picked.map(({ id, closedAt }) => ({ id, closedAt }))
      }).then(
        (result) => {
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
