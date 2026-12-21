import { useCallback, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboActionResult } from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { decideQuiboApprovalRpc, launchQuiboTicketRpc } from './quibo-runtime-client'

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

export function useQuiboShellActions(
  target: RuntimeClientTarget,
  selectedOrgName: string | null,
  refreshAll: () => Promise<void>
) {
  const t = useTranslate()
  const [busyActionId, setBusyActionId] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)

  const decideApproval = useCallback(
    async (approvalId: string, decision: 'approved' | 'rejected'): Promise<QuiboActionResult> => {
      if (!selectedOrgName) {
        return {
          ok: false,
          error: t('quibo.shell.selectOrganisationFirst', 'Select an organisation first.')
        }
      }
      setActionNotice(null)
      return runWithBusyId(approvalId, setBusyActionId, async () => {
        const result = await decideQuiboApprovalRpc(target, {
          orgName: selectedOrgName,
          approvalId,
          decision
        })
        if (result.ok) {
          setActionNotice(
            decision === 'approved'
              ? t('quibo.shell.notice.approved', 'Approved.')
              : t('quibo.shell.notice.rejected', 'Rejected.')
          )
          await refreshAll()
        } else if (result.error) {
          setActionNotice(result.error)
        }
        return result
      })
    },
    [target, selectedOrgName, refreshAll, t]
  )

  const launchTicket = useCallback(
    async (ticketId: string): Promise<QuiboActionResult> => {
      if (!selectedOrgName) {
        return {
          ok: false,
          error: t('quibo.shell.selectOrganisationFirst', 'Select an organisation first.')
        }
      }
      setActionNotice(null)
      return runWithBusyId(ticketId, setBusyActionId, async () => {
        const result = await launchQuiboTicketRpc(target, {
          orgName: selectedOrgName,
          ticketId
        })
        if (result.ok) {
          setActionNotice(t('quibo.shell.notice.launchedTicket', 'Launched ticket.'))
          await refreshAll()
        } else if (result.error) {
          setActionNotice(result.error)
        }
        return result
      })
    },
    [target, selectedOrgName, refreshAll, t]
  )

  return { busyActionId, actionNotice, decideApproval, launchTicket }
}
