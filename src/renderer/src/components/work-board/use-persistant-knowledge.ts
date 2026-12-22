import { useCallback, useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type PersistantKnowledgeView = {
  id: string
  scope: 'shared' | 'project'
  project: string | null
  kind: 'preference' | 'rule' | 'lesson' | 'decision'
  title: string
  body: string
  source: string | null
  revision: number
  archivedAt: number | null
}

export function usePersistantKnowledge(
  target: RuntimeClientTarget | null
): PersistantKnowledgeView[] {
  const [knowledge, setKnowledge] = useState<PersistantKnowledgeView[]>([])
  const load = useCallback(async () => {
    if (!target) {
      setKnowledge([])
      return
    }
    try {
      const result = await callRuntimeRpc<{ knowledge: PersistantKnowledgeView[] }>(
        target,
        'orchestration.persistant.knowledgeList',
        { includeArchived: false },
        { background: true, skipCompatibilityCheck: true }
      )
      setKnowledge(result.knowledge)
    } catch {
      // Older hosts can still use the work board without knowledge support.
    }
  }, [target])

  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), 30_000)
    return () => clearInterval(timer)
  }, [load])

  return knowledge
}
