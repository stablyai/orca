import { useCallback, useEffect, useState } from 'react'
import type { QuiboAutoStart } from '../../../../shared/quibo/auto-start'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getQuiboAutoStartRpc, setQuiboAutoStartRpc } from './quibo-auto-start-client'

/** An organisation's Auto-start as its engine has it saved. Remount it for another organisation. */
export function useQuiboAutoStart(target: RuntimeClientTarget, orgName: string, enabled = true) {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  /** Null while it is read. */
  const [saved, setSaved] = useState<QuiboAutoStart | null>(null)
  const [saving, setSaving] = useState(false)
  /** Why the last change was not confirmed; null when it was. */
  const [problem, setProblem] = useState<string | null>(null)
  const [reads, setReads] = useState(0)

  useEffect(() => {
    if (!enabled) {
      return
    }
    let current = true
    void getQuiboAutoStartRpc(
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
      orgName
    ).then((answer) => current && setSaved(answer))
    return () => {
      current = false
    }
  }, [environmentId, orgName, enabled, reads])

  const reload = useCallback(() => {
    setSaved(null)
    setProblem(null)
    setReads((count) => count + 1)
  }, [])

  const change = async (next: boolean): Promise<void> => {
    setSaving(true)
    setProblem(null)
    const answer = await setQuiboAutoStartRpc(target, orgName, next)
    if (answer.status === 'ready') {
      setSaved(answer)
    } else {
      setProblem(answer.status === 'unavailable' ? answer.error : '')
      // The engine may have saved it all the same, so only a new read tells.
      setSaved(await getQuiboAutoStartRpc(target, orgName))
    }
    setSaving(false)
  }

  return { saved, saving, problem, change, reload }
}
