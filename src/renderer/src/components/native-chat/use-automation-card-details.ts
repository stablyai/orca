import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AUTOMATIONS_CHANGED_EVENT,
  automationsChangedWindowDetail
} from '@/components/automations/events/automations-changed-window-event'
import {
  isAutomationNotFoundError,
  listRecentAutomationRunsForTarget,
  showAutomationForTarget,
  type AutomationHostTarget
} from '@/components/automations/hosts/automation-host-client'
import type { Automation } from '../../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'

export const AUTOMATION_CARD_RECENT_RUNS = 3

export type AutomationCardDetails =
  | { status: 'loading' }
  | { status: 'deleted' }
  | { status: 'error' }
  | { status: 'ready'; automation: Automation; runs: AutomationRun[] }

/** An opened card's automation and newest runs from its host; re-read when that host's automations change, never polled. */
export function useAutomationCardDetails(
  /** The chat's host; null for this computer. */
  environmentId: string | null,
  automationId: string
): {
  details: AutomationCardDetails
  reload: () => void
  replace: (next: Automation) => void
} {
  const [details, setDetails] = useState<AutomationCardDetails>({
    status: 'loading'
  })
  const reads = useRef(0)
  const load = useCallback(async (): Promise<void> => {
    // Only the latest read lands, so a slow earlier one cannot overwrite it.
    const read = ++reads.current
    const target: AutomationHostTarget =
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }
    const readAutomation = async (): Promise<Automation> => {
      const automation = await showAutomationForTarget(target, automationId)
      // Run now starts the host's current automation, so an open card shows it without waiting for the runs.
      if (read === reads.current) {
        setDetails((current) =>
          current.status === 'ready' && current.automation.id === automationId
            ? { ...current, automation }
            : current
        )
      }
      return automation
    }
    try {
      const [automation, runs] = await Promise.all([
        readAutomation(),
        listRecentAutomationRunsForTarget(target, automationId, AUTOMATION_CARD_RECENT_RUNS)
      ])
      if (read === reads.current) {
        setDetails({ status: 'ready', automation, runs })
      }
    } catch (error) {
      if (read !== reads.current) {
        return
      }
      if (isAutomationNotFoundError(error)) {
        setDetails({ status: 'deleted' })
        return
      }
      // A failed re-read keeps what the card already shows.
      setDetails((current) =>
        current.status === 'ready' && current.automation.id === automationId
          ? current
          : { status: 'error' }
      )
    }
  }, [automationId, environmentId])

  useEffect(() => {
    void load()
    const onChanged = (event: Event): void => {
      if ((automationsChangedWindowDetail(event).environmentId ?? null) === environmentId) {
        void load()
      }
    }
    window.addEventListener(AUTOMATIONS_CHANGED_EVENT, onChanged)
    return () => {
      window.removeEventListener(AUTOMATIONS_CHANGED_EVENT, onChanged)
      // Nothing lands after the card closes.
      reads.current += 1
    }
  }, [environmentId, load])

  const replace = useCallback((next: Automation) => {
    setDetails((current) =>
      current.status === 'ready' ? { ...current, automation: next } : current
    )
  }, [])
  return { details, reload: () => void load(), replace }
}
