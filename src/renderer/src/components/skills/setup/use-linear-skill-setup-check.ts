import { useEffect, useState } from 'react'

type SetupCheckResult = 'idle' | 'checking' | 'ready'

/** Follows a Re-check until the skill is found; a check started for another target reads as idle. */
export function useLinearSkillSetupCheck({
  identity,
  missingSetup,
  setupReady
}: {
  identity: string
  missingSetup: boolean
  setupReady: boolean
}): { result: SetupCheckResult; start: () => void } {
  const [result, setResult] = useState<SetupCheckResult>('idle')
  const [checkedIdentity, setCheckedIdentity] = useState<string | null>(null)
  const isForThisTarget = checkedIdentity === identity

  /* oxlint-disable react-doctor/no-adjust-state-on-prop-change -- the check ends when a later skill read says so */
  useEffect(() => {
    if (result === 'idle') {
      return
    }
    if (!isForThisTarget) {
      setResult('idle')
      setCheckedIdentity(null)
      return
    }
    if (result === 'checking' && setupReady) {
      setResult('ready')
      return
    }
    if (missingSetup) {
      setResult('idle')
    }
  }, [isForThisTarget, missingSetup, result, setupReady])
  /* oxlint-enable react-doctor/no-adjust-state-on-prop-change */

  return {
    result: isForThisTarget ? result : 'idle',
    start: () => {
      setCheckedIdentity(identity)
      setResult('checking')
    }
  }
}
