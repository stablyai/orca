import { useMemo, useRef } from 'react'
import { useMobilePendingControl } from '../components/controls/use-mobile-pending-control'

/** One member's Resume: `pending` shows on each of its waiting lines, since one press runs them all. */
export type MobileBotGroupResume = { pending: boolean; press: () => void }

export function useMobileBotGroupResume(resume: () => Promise<boolean>): MobileBotGroupResume {
  const control = useMobilePendingControl<'resume'>()
  const run = useRef(control.run)
  const pending = control.pending !== null
  return useMemo(
    () => ({ pending, press: () => void run.current('resume', resume) }),
    [pending, resume]
  )
}
