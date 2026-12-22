import { useEffect, useMemo, useState } from 'react'
import type { QuiboOrgDirectory } from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import {
  getQuiboActiveAccountsRpc,
  getQuiboOrgDirectoryRpc,
  type QuiboActiveAccounts
} from './quibo-runtime-client'

export type QuiboOrgFacts = {
  /** Null while the answer is on its way or the engine is away. */
  directory: QuiboOrgDirectory | null
  /** Null when not known. */
  accounts: QuiboActiveAccounts | null
}

const NOTHING: QuiboOrgFacts = { directory: null, accounts: null }

/** Read each time `enabled` turns on, never polled. */
export function useQuiboOrgFacts(
  entry: QuiboPipelineComputer | null,
  orgName: string | null,
  enabled: boolean
): QuiboOrgFacts {
  const target = entry?.computer.target
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const connected = enabled && entry?.computer.connection === 'connected'
  const engineOnline = connected && entry.state !== 'offline'
  const question = useMemo(() => ({ environmentId, orgName }), [environmentId, orgName])
  const [answer, setAnswer] = useState<QuiboOrgFacts & { question: object }>({
    question,
    ...NOTHING
  })

  useEffect(() => {
    if (!connected || question.orgName === null) {
      return
    }
    let current = true
    const from: RuntimeClientTarget = question.environmentId
      ? { kind: 'environment', environmentId: question.environmentId }
      : { kind: 'local' }
    const store = (part: Partial<QuiboOrgFacts>): void => {
      if (current) {
        setAnswer((held) => ({
          ...(held.question === question ? held : NOTHING),
          ...part,
          question
        }))
      }
    }
    void getQuiboActiveAccountsRpc(from).then(
      (accounts) => store({ accounts }),
      () => store({ accounts: null })
    )
    if (engineOnline) {
      void getQuiboOrgDirectoryRpc(from, question.orgName).then(
        (directory) => store({ directory }),
        () => store({ directory: { status: 'unavailable', error: '' } })
      )
    }
    return () => {
      current = false
    }
  }, [question, connected, engineOnline])

  return answer.question === question ? answer : NOTHING
}
