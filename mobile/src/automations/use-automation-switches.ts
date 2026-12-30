import { useCallback, useLayoutEffect, useRef } from 'react'
import { useOptimisticSwitches } from '../components/controls/use-optimistic-switches'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerError } from '../platform/haptics/haptics'
import { automationErrorMessage, automationOutcomeUnknownMessage } from './automation-error'
import { automationUpdateWrite } from './automation-operations'
import type { MobileAutomation, MobileAutomationRow } from './automation-reply-schema'
import type { useAutomationCatalog } from './use-automation-catalog'
import { automationOwnedBy } from './use-automation-runs'

/** The switches that turn automations on and off, on the Automations page and on Home. */
export function useAutomationSwitches(
  catalog: Pick<ReturnType<typeof useAutomationCatalog>, 'send' | 'setRows'>,
  on: {
    saved?: (automation: MobileAutomation) => void
    failed: (title: string, reason: string) => void
  }
) {
  const translate = useMobileTranslation()
  const { valueOf, flip } = useOptimisticSwitches()
  const latest = useRef({ catalog, on, t: translate })
  useLayoutEffect(() => {
    latest.current = { catalog, on, t: translate }
  })
  const toggle = useCallback(
    (row: MobileAutomationRow, enabled: boolean) => {
      const { id, name } = row.automation
      flip(id, enabled, async () => {
        const failure = await latest.current.catalog.send(
          async (client) =>
            automationUpdateWrite.interpret(
              await automationUpdateWrite.request(
                client,
                { ...automationOwnedBy(row), updates: { enabled } },
                { failWhenDisconnected: true }
              )
            ),
          ({ automation }) => {
            latest.current.catalog.setRows((rows) =>
              rows.map((entry) => (entry.automation.id === id ? { ...entry, automation } : entry))
            )
            latest.current.on.saved?.(automation)
          }
        )
        if (failure) {
          const { on: tell, t } = latest.current
          if (failure !== 'outcome-unknown') {
            triggerError()
          }
          tell.failed(
            t('home.automationsTab.toggleFailed', 'Couldn’t update {{name}}', { name }),
            failure === 'outcome-unknown'
              ? automationOutcomeUnknownMessage(t)
              : automationErrorMessage(failure.failure, t)
          )
        }
      })
    },
    [flip]
  )
  return {
    enabledOf: useCallback(
      (row: MobileAutomationRow) => valueOf(row.automation.id, row.automation.enabled),
      [valueOf]
    ),
    toggle
  }
}
