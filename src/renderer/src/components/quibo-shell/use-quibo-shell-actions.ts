import { useCallback, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboActionResult } from '../../../../shared/quibo/control-room-types'
import type { QuiboActedItem } from './quibo-affected-computers'
import {
  answerQuiboTicketRpc,
  cancelQuiboTicketRpc,
  decideQuiboApprovalRpc,
  editQuiboTicketRpc,
  launchQuiboTicketRpc
} from './quibo-runtime-client'
import type { QuiboTicketEdit } from './QuiboEditTicketDialog'
import type { QuiboSourcedApproval, QuiboSourcedTicket } from './quibo-work-items'

// Module-level because React Compiler skips functions containing try/finally.
async function runWithBusyId<T>(
  id: string,
  setBusyId: (id: string | null) => void,
  run: () => Promise<T>
): Promise<T> {
  setBusyId(id)
  try {
    return await run()
  } finally {
    setBusyId(null)
  }
}

export function useQuiboShellActions(refreshItem: (item: QuiboActedItem) => Promise<void>) {
  const t = useTranslate()
  const [busyActionId, setBusyActionId] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)

  const decideApproval = useCallback(
    async (
      { id: approvalId, ticketId, key, source }: QuiboSourcedApproval,
      decision: 'approved' | 'rejected',
      note?: string
    ): Promise<QuiboActionResult> => {
      if (!source) {
        return {
          ok: false,
          error: t(
            'quibo.shell.pickComputerFirst',
            'Pick the computer this came from in the status bar, then try again.'
          )
        }
      }
      setActionNotice(null)
      return runWithBusyId(key, setBusyActionId, async () => {
        const result = await decideQuiboApprovalRpc(source.target, {
          orgName: source.orgName,
          approvalId,
          decision,
          ...(note ? { note } : {})
        })
        if (result.ok) {
          setActionNotice(
            decision === 'approved'
              ? t('quibo.shell.notice.approved', 'Approved.')
              : t('quibo.shell.notice.rejected', 'Rejected.')
          )
          await refreshItem({ computerId: source.computerId, ticketId, approvalId })
        } else if (result.error) {
          setActionNotice(result.error)
        }
        return result
      })
    },
    [refreshItem, t]
  )

  const launchTicket = useCallback(
    async ({ id: ticketId, key, source }: QuiboSourcedTicket): Promise<QuiboActionResult> => {
      if (!source) {
        return {
          ok: false,
          error: t(
            'quibo.shell.pickComputerFirst',
            'Pick the computer this came from in the status bar, then try again.'
          )
        }
      }
      setActionNotice(null)
      return runWithBusyId(key, setBusyActionId, async () => {
        const result = await launchQuiboTicketRpc(source.target, {
          orgName: source.orgName,
          ticketId
        })
        if (result.ok) {
          setActionNotice(
            result.waitsFor ?? t('quibo.shell.notice.launchedTicket', 'Launched ticket.')
          )
          await refreshItem({ computerId: source.computerId, ticketId })
        } else if (result.error) {
          setActionNotice(result.error)
        }
        return result
      })
    },
    [refreshItem, t]
  )

  /** Whether the engine took the answer; the notice says why it did not. */
  const answerTicket = useCallback(
    async ({ id: ticketId, key, source }: QuiboSourcedTicket, text: string): Promise<boolean> => {
      if (!source) {
        return false
      }
      setActionNotice(null)
      return runWithBusyId(key, setBusyActionId, async () => {
        const failed = t('quibo.shell.answer.failed', 'The answer could not be sent.')
        const result = await answerQuiboTicketRpc(source.target, {
          orgName: source.orgName,
          ticketId,
          text
        }).catch((): QuiboActionResult => ({ ok: false, error: failed }))
        if (!result?.ok) {
          setActionNotice(
            result
              ? (result.error ?? failed)
              : t(
                  'quibo.shell.answer.needsUpdate',
                  'Update Quibo on the computer of this ticket to answer from here.'
                )
          )
          return false
        }
        setActionNotice(
          [
            t('quibo.shell.answer.sent', 'Answer sent. The next agent on this ticket reads it.'),
            result.waitsFor
          ]
            .filter(Boolean)
            .join(' ')
        )
        await refreshItem({ computerId: source.computerId, ticketId })
        return true
      })
    },
    [refreshItem, t]
  )

  /** Answers what went wrong, for the dialog that asked; null when the engine took it. */
  const cancelTicket = useCallback(
    async ({ id: ticketId, key, source }: QuiboSourcedTicket): Promise<string | null> => {
      if (!source) {
        return t(
          'quibo.shell.pickComputerFirst',
          'Pick the computer this came from in the status bar, then try again.'
        )
      }
      setActionNotice(null)
      return runWithBusyId(key, setBusyActionId, async () => {
        const failed = t('quibo.shell.cancelTicket.failed', 'The ticket could not be cancelled.')
        const result = await cancelQuiboTicketRpc(source.target, {
          orgName: source.orgName,
          ticketId
        }).catch(() => ({ ok: false, error: failed }))
        if (!result) {
          return t(
            'quibo.shell.cancelTicket.needsUpdate',
            'Update Quibo on the computer of this ticket to cancel it from here.'
          )
        }
        if (!result.ok) {
          return result.error ?? failed
        }
        await refreshItem({ computerId: source.computerId, ticketId })
        return null
      })
    },
    [refreshItem, t]
  )

  /** Answers what went wrong, for the dialog that asked; null when the engine took it. */
  const editTicket = useCallback(
    async (
      { id: ticketId, key, source }: QuiboSourcedTicket,
      edit: QuiboTicketEdit
    ): Promise<string | null> => {
      if (!source) {
        return t(
          'quibo.shell.pickComputerFirst',
          'Pick the computer this came from in the status bar, then try again.'
        )
      }
      return runWithBusyId(key, setBusyActionId, async () => {
        const failed = t('quibo.shell.editTicket.failed', 'The ticket could not be saved.')
        const result = await editQuiboTicketRpc(source.target, {
          orgName: source.orgName,
          ticketId,
          ...edit
        }).catch((): QuiboActionResult => ({ ok: false, error: failed }))
        if (!result) {
          return t(
            'quibo.shell.editTicket.needsUpdate',
            'Update Quibo on the computer of this ticket to edit it from here.'
          )
        }
        if (!result.ok) {
          return result.error ?? failed
        }
        await refreshItem({ computerId: source.computerId, ticketId })
        return null
      })
    },
    [refreshItem, t]
  )

  return {
    busyActionId,
    actionNotice,
    decideApproval,
    launchTicket,
    answerTicket,
    cancelTicket,
    editTicket
  }
}
