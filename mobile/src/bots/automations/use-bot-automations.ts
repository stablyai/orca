import { useCallback, useState } from 'react'
import type { BotAutomationRow } from '../../../../src/shared/bots/automations/bot-automation-rows'
import type { BotAutomationView } from '../../../../src/shared/bots/work/bot-activity-schema'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isWriteUnconfirmed, sendRememberedWrite } from '../../transport/rpc/remembered-write'
import { automationOutcomeUnknownMessage } from '../../automations/automation-error'
import { automationDeleteWrite } from '../../automations/automation-operations'
import { automationRunNow, automationSetEnabled } from './bot-automation-operations'
import { failToast } from '../../components/feedback/fail-toast'

type Row = BotAutomationRow<BotAutomationView>

// The row stays busy while it waits.
const RUN_RECONNECT_WAIT_MS = 30_000

/** The bot's Automations as its host lists them with Activity, plus Run Now, Pause/Resume and Delete,
 *  and its waits with Cancel (a delete too). */
export function useBotAutomations({
  client,
  rows,
  waits,
  showToast
}: {
  client: RpcClient | null
  /** Null while loading or from a host that doesn't compose them yet. */
  rows: readonly Row[] | null
  waits: readonly Row[]
  showToast: (message: string, durationMs?: number) => void
}) {
  // A saved switch, until the host's next list carries a newer record of that automation.
  const t = useMobileTranslation()
  const [saved, setSaved] = useState<ReadonlyMap<string, BotAutomationView>>(new Map())
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set())
  // A deleted automation or cancelled wait is gone on the host; the next Activity read drops it too.
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(new Set())

  const shown = rows
    ?.filter((row) => !deleted.has(row.automation.id))
    .map((row) => {
      const mine = saved.get(row.automation.id)
      return mine && mine.updatedAt >= row.automation.updatedAt ? { ...row, automation: mine } : row
    })

  const mark = (id: string, busy: boolean) =>
    setSaving((previous) => {
      const next = new Set(previous)
      if (busy) {
        next.add(id)
      } else {
        next.delete(id)
      }
      return next
    })

  const setAutomationEnabled = useCallback(
    async (id: string, next: boolean) => {
      if (!client) {
        return
      }
      mark(id, true)
      try {
        const { automation } = automationSetEnabled.interpret(
          await automationSetEnabled.request(
            client,
            { id, updates: { enabled: next } },
            { failWhenDisconnected: true }
          )
        )
        setSaved((previous) => new Map(previous).set(automation.id, automation))
      } catch (error) {
        failToast(
          showToast,
          error instanceof Error ? error.message : t('bots.saveFailed', 'Couldn’t save'),
          1800
        )
      } finally {
        mark(id, false)
      }
    },
    [client, showToast, t]
  )

  const runNow = useCallback(
    async (id: string) => {
      if (!client) {
        return
      }
      mark(id, true)
      try {
        const { reply } = await sendRememberedWrite(
          client,
          { method: automationRunNow.operation.method, reconnectWaitMs: RUN_RECONNECT_WAIT_MS },
          (host, clientWriteId) =>
            automationRunNow.request(host, { id, clientWriteId }, { failWhenDisconnected: true })
        )
        automationRunNow.interpret(reply)
        showToast(t('bots.automations.runQueued', 'Automation run queued.'))
      } catch (error) {
        if (isWriteUnconfirmed(error)) {
          showToast(automationOutcomeUnknownMessage(t), 4000)
          return
        }
        failToast(
          showToast,
          error instanceof Error
            ? error.message
            : t('bots.automations.runFailed', 'Couldn’t start the run'),
          1800
        )
      } finally {
        mark(id, false)
      }
    },
    [client, showToast, t]
  )

  const remove = useCallback(
    async (id: string) => {
      if (!client) {
        return
      }
      mark(id, true)
      try {
        const { removed } = automationDeleteWrite.interpret(
          await automationDeleteWrite.request(client, { id }, { failWhenDisconnected: true })
        )
        if (removed) {
          setDeleted((previous) => new Set(previous).add(id))
        }
      } catch (error) {
        failToast(
          showToast,
          error instanceof Error ? error.message : t('bots.saveFailed', 'Couldn’t save'),
          1800
        )
      } finally {
        mark(id, false)
      }
    },
    [client, showToast, t]
  )

  return {
    rows: shown ?? null,
    waits: waits.filter((row) => !deleted.has(row.automation.id)),
    saving,
    setAutomationEnabled,
    runNow,
    remove
  }
}
