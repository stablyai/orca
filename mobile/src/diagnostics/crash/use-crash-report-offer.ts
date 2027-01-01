import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Platform } from 'react-native'
import { currentAppStateStatus } from '../../platform/app-state-status'
import {
  importNativeCrashes,
  mobileCrashStore,
  settleHeldPageCrashes,
  submitMobileCrashReport
} from './mobile-crash-capture'
import type { MobileCrashReport } from './mobile-crash-report'

/** Offers each saved crash report once per launch, one at a time, and settles it in the store: sent, declined or
 *  kept for the next launch after a failed send. */
export function useCrashReportOffer(onSent: () => void) {
  const [report, setReport] = useState<MobileCrashReport | null>(null)
  const [visible, setVisible] = useState(false)
  const [notes, setNotes] = useState('')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)

  // Each report is offered once per launch, one sheet at a time.
  const asked = useRef(new Set<string>())
  const open = useRef(false)
  // A failed send leaves its report for the next launch, whatever closes the sheet.
  const keptForRetry = useRef(false)
  // A sheet closed during a send hides at once; the send's answer then settles the report.
  const sendInFlight = useRef(false)
  const closedDuringSend = useRef(false)
  const askNext = useCallback((): void => {
    try {
      // A launch in the background (a push, on iOS) shows no sheet; ask when someone is looking.
      if (currentAppStateStatus() !== 'active') {
        return
      }
      // One a failed send kept is not offered twice in a launch, and must not hold back the others.
      const next = mobileCrashStore.pending().find((saved) => !asked.current.has(saved.id))
      if (!next || open.current || sendInFlight.current) {
        return
      }
      asked.current.add(next.id)
      open.current = true
      keptForRetry.current = false
      setReport(next)
      setNotes('')
      setDetailsOpen(false)
      setFailed(false)
      setVisible(true)
    } catch (failure) {
      // This sits outside every error boundary; a prompt that cannot open must not take the app with it.
      console.warn('[crash-report] could not offer a saved report', failure)
    }
  }, [])

  useEffect(() => {
    // A hold left by an earlier launch is a fault its page recovered from.
    settleHeldPageCrashes(false)
    importNativeCrashes()
    askNext()
    const unsubscribe = mobileCrashStore.subscribe(askNext)
    const appState = AppState.addEventListener('change', () => {
      // iOS delivers a crash's diagnostics some time after launch; look again when the app comes forward.
      if (Platform.OS === 'ios' && currentAppStateStatus() === 'active') {
        importNativeCrashes()
      }
      askNext()
    })
    return () => {
      unsubscribe()
      appState.remove()
    }
  }, [askNext])

  // Asked once: a report the user closed the sheet on does not come back at the next launch.
  const close = (): void => {
    if (sendInFlight.current) {
      closedDuringSend.current = true
      open.current = false
      setVisible(false)
      return
    }
    if (report && !keptForRetry.current) {
      mobileCrashStore.dismiss(report.id)
    }
    open.current = false
    setVisible(false)
  }

  // The answer is no, even to a report a failed send had kept for the next launch.
  const dontSend = (): void => {
    keptForRetry.current = false
    close()
  }

  const send = (): void => {
    if (!report || sendInFlight.current) {
      return
    }
    sendInFlight.current = true
    closedDuringSend.current = false
    setSending(true)
    setFailed(false)
    void submitMobileCrashReport(report, notes)
      .catch(() => ({ ok: false as const }))
      .then((result) => {
        sendInFlight.current = false
        setSending(false)
        if (closedDuringSend.current) {
          // Closed mid-send: a failed report stays for the next launch, a sent one is done.
          closedDuringSend.current = false
          if (result.ok) {
            mobileCrashStore.markSent(report.id)
            onSent()
          }
          askNext()
          return
        }
        if (!result.ok) {
          // Kept for the next launch, when the phone may be back online.
          keptForRetry.current = true
          setFailed(true)
          return
        }
        mobileCrashStore.markSent(report.id)
        close()
        onSent()
      })
  }

  return {
    report,
    visible,
    notes,
    setNotes,
    detailsOpen,
    setDetailsOpen,
    sending,
    failed,
    askNext,
    close,
    dontSend,
    send
  }
}
