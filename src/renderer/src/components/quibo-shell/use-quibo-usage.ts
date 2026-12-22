import { useEffect, useMemo, useState } from 'react'
import type { QuiboUsageReport } from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getQuiboUsageRpc, type QuiboNoReport, type QuiboPeriodArgs } from './quibo-runtime-client'
import { usagePeriodStart, type QuiboUsagePeriod } from './quibo-usage-totals'

type UsageRead = {
  target: RuntimeClientTarget
  /** False while the computer or its engine is known to be away. */
  reachable: boolean
  orgName: string
  period: QuiboUsagePeriod
  /** Raise it to read again. */
  refreshCount: number
}

/** Read when shown and on request, never polled. Null while the first answer is on its way. */
export function useQuiboPeriodReport<T>(
  /** Must be the same function on every render. */
  read: (target: RuntimeClientTarget, args: QuiboPeriodArgs) => Promise<T>,
  { target, reachable, orgName, period, refreshCount }: UsageRead
): T | QuiboNoReport | null {
  // Why: status polls rebuild the target object, which must not read the usage again.
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const question = useMemo(
    () => ({ environmentId, orgName, period }),
    [environmentId, orgName, period]
  )
  const [answer, setAnswer] = useState<{ question: object; report: T | QuiboNoReport } | null>(null)

  useEffect(() => {
    if (!reachable) {
      return
    }
    let current = true
    const from = usagePeriodStart(question.period, new Date())
    void read(
      question.environmentId
        ? { kind: 'environment', environmentId: question.environmentId }
        : { kind: 'local' },
      { orgName: question.orgName, ...(from ? { from } : {}) }
    )
      .catch((): QuiboNoReport => ({ status: 'unavailable', error: '' }))
      .then((report) => {
        if (current) {
          setAnswer({ question, report })
        }
      })
    return () => {
      current = false
    }
  }, [read, question, reachable, refreshCount])

  return answer?.question === question ? answer.report : null
}

export const useQuiboUsage = (input: UsageRead): QuiboUsageReport | null =>
  useQuiboPeriodReport(getQuiboUsageRpc, input)
