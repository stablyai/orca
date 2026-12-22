import { useEffect, useMemo, useState } from 'react'
import type { QuiboFailureReport } from '../../../../shared/quibo/control-room-types'
import type { HealthReading } from './quibo-factory-health'
import { getQuiboRepeatedFailuresRpc } from './quibo-runtime-client'
import { LOCAL_ID } from './use-quibo-physical-computers'

export type FailureReports = Readonly<Record<string, QuiboFailureReport>>

const NO_REPORTS: FailureReports = {}

/** Read when shown and on request, never polled. A computer has no entry until it answers. */
export function useQuiboRepeatedFailures(
  readings: readonly HealthReading[],
  orgName: string,
  /** Raise it to read again. */
  refreshCount: number
): FailureReports {
  const ready = readings.filter(({ state }) => state === 'ready')
  // Why: status polls rebuild the readings, which must not ask again.
  const asked = ready.map(({ computer }) => encodeURIComponent(computer.id)).join(' ')
  const question = useMemo(() => ({ asked, orgName }), [asked, orgName])
  const [answer, setAnswer] = useState<{ question: object; reports: FailureReports } | null>(null)

  useEffect(() => {
    let current = true
    for (const id of question.asked.split(' ').filter(Boolean).map(decodeURIComponent)) {
      void getQuiboRepeatedFailuresRpc(
        id === LOCAL_ID ? { kind: 'local' } : { kind: 'environment', environmentId: id },
        question.orgName
      )
        .catch((): QuiboFailureReport => ({ status: 'unavailable', error: '' }))
        .then((report) => {
          if (current) {
            setAnswer((prev) => ({
              question,
              reports: { ...(prev?.question === question ? prev.reports : {}), [id]: report }
            }))
          }
        })
    }
    return () => {
      current = false
    }
  }, [question, refreshCount])

  return answer?.question === question ? answer.reports : NO_REPORTS
}
