import { findMissingNativeChatComposerDraftImages } from '../../drafts/native-chat-composer-draft-image-check'
import { useTranslate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  questionDeliveryLock,
  savedQuestions,
  subscribeQuestions,
  type QuestionChange,
  type SavedQuestion
} from '@/store/native-chat/drafts/saved-questions'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import { questionOwner } from './save-composer-question'

// Splitting the pane remounts the source composer before the child reports delivery.
// Keep the pending action across that remount. A full reload still requires a delivery check.
const pending = new Map<string, string>()
const settled = new EventTarget()

async function withPendingQuestion(
  owner: string,
  id: string,
  operation: string,
  send: () => Promise<void>,
  onFailure: () => void
): Promise<void> {
  pending.set(owner, id)
  try {
    await navigator.locks.request(questionDeliveryLock(operation), send)
  } catch {
    // The persisted operation id stays visible for reconciliation after a lost reply.
    onFailure()
  } finally {
    pending.delete(owner)
    // Clear the spinner with the refreshed rows, never with a stale claim that looks lost.
    settled.dispatchEvent(new Event(owner))
  }
}

export function useSavedQuestions(
  transport: NativeChatStructuredComposerTransport,
  submissions: readonly AgentJournalSubmission[],
  blocked: boolean,
  forkBlocked: string | null
) {
  const t = useTranslate()
  const owner = questionOwner(transport)
  const [rows, setRows] = useState<SavedQuestion[]>([])
  const [failed, setFailed] = useState(false)
  const [sending, setSending] = useState(() => pending.get(owner))
  const reads = useRef(0)
  const read = useCallback(() => {
    const at = ++reads.current
    void savedQuestions(owner)
      .then((value) => {
        if (at === reads.current) {
          setRows(value)
          setSending(pending.get(owner))
          setFailed(false)
        }
      })
      .catch(() => {
        if (at === reads.current) {
          setSending(pending.get(owner))
          setFailed(true)
        }
      })
  }, [owner])
  useEffect(() => {
    const off = subscribeQuestions(owner, read)
    settled.addEventListener(owner, read)
    read()
    return () => {
      settled.removeEventListener(owner, read)
      off()
    }
  }, [read, owner])

  const change = useCallback(
    async (action: QuestionChange) => {
      try {
        await savedQuestions(owner, action)
        return true
      } catch {
        setFailed(true)
        return false
      }
    },
    [owner]
  )

  // The source journal can settle ordinary sends even after reload. Fork receipts belong to the child.
  useEffect(() => {
    if (failed) {
      return
    }
    for (const item of rows) {
      const operation = item.operation
      if (!operation || item.forking) {
        continue
      }
      const receipt = submissions.find((s) => s.clientMessageId === operation)
      if (receipt?.dispatchState === 'accepted' || receipt?.dispatchState === 'rejected') {
        void change({
          kind: receipt.dispatchState === 'accepted' ? 'accepted' : 'release',
          item,
          operation
        })
      }
    }
  }, [rows, submissions, change, failed])

  const availableFork = useLatestHandler((item: SavedQuestion) => {
    if (
      forkBlocked ||
      item.epoch !== transport.questionEpoch ||
      (item.sequence ?? 0) < (transport.questionFloor ?? 0)
    ) {
      return undefined
    }
    return transport.sideChat
  })

  const send = async (item: SavedQuestion, forking = false) => {
    const point = transport.sideChat?.finishedForkItemId
    const epoch = transport.questionEpoch
    const floor = transport.questionFloor ?? 0
    if (
      pending.has(owner) ||
      (forking ? !!forkBlocked || !point : blocked) ||
      !epoch ||
      epoch !== item.epoch ||
      (item.sequence ?? 0) < floor ||
      item.operation
    ) {
      return
    }
    const operation = createStructuredAgentSessionOperationId(createNonSecureContextUuid)
    const current = transport.capturePresentation()
    const reveal = forking ? undefined : transport.captureAdmittedReveal?.()
    const claimed = { ...item, operation, revision: item.revision + 1 }
    setSending(item.id)
    const release = () => change({ kind: 'release', item: claimed, operation })
    return withPendingQuestion(
      owner,
      item.id,
      operation,
      async () => {
        if (!(await change({ kind: 'claim', item, operation, epoch, floor, forking }))) {
          return
        }
        if (
          item.images?.length &&
          (transport.runtime !== 'local' ||
            transport.acceptsImages === false ||
            (await findMissingNativeChatComposerDraftImages(item.images)).size > 0)
        ) {
          await release()
          transport.onError(
            t(
              'components.native-chat.savedQuestions.image',
              'This image is unavailable or the agent cannot accept it. Check the original file and agent.'
            )
          )
          return
        }
        if (!current()) {
          await release()
          return
        }
        if (forking) {
          const side = availableFork(item)
          if (!side || side.finishedForkItemId !== point) {
            await release()
            return
          }
          // Only the child launch knows the delivery result. Never fall back to the source chat.
          const delivery = await side.open(item.text, {
            requestId: operation,
            attachments: item.images?.map(({ path }) => ({ path, previewUri: '' }))
          })
          if ('refused' in delivery) {
            await release()
            if (current()) {
              transport.onError(delivery.refused)
            }
          } else if (delivery.started) {
            await change({ kind: 'accepted', item: claimed, operation })
          } else if (!delivery.unconfirmed) {
            await release()
          }
          return
        }
        const result = await new Promise<string>((resolve, reject) => {
          const admitted = transport.send(item.text, item.images ?? [], {
            callerKeepsText: true,
            requireIdleContext: { epoch, sequence: item.sequence ?? 0 },
            manualOperationId: operation,
            onSettled: resolve
          })
          void Promise.resolve(admitted).then((taken) => {
            if (!taken) {
              resolve('returned')
            }
          }, reject)
        })
        if (result === 'returned') {
          await release()
        }
        if (result === 'recorded') {
          reveal?.()
        }
      },
      () => setFailed(true)
    )
  }
  // A journal entry can still be on its way to the agent after the host recorded it.
  // Never offer manual recovery while that entry is pending or already decided.
  const recorded = rows.find(
    (item) =>
      item.operation &&
      !item.forking &&
      submissions.some(
        (entry) => entry.clientMessageId === item.operation && entry.dispatchState !== 'unknown'
      )
  )
  return { rows, failed, read, change, send, forkBlocked, sending: sending ?? recorded?.id ?? null }
}
