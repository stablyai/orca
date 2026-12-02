import { useEffect, useState } from 'react'
import type {
  CnbTaskRequest,
  CnbTaskResult,
  CnbKind
} from '../../../../../shared/work-items/cnb-native-tasks'
import { useAppStore } from '@/store'
export const requestCnb = (q: CnbTaskRequest): Promise<CnbTaskResult> =>
  window.api.plugins.cnbNativeTasks!(q)
export function useCnbRead(
  q: CnbTaskRequest | null,
  revision: number
): { data?: CnbTaskResult; error?: string } {
  const key = JSON.stringify(q)
  const [state, set] = useState<{
    key: string
    revision: number
    data?: CnbTaskResult
    error?: string
  }>()
  useEffect(() => {
    if (key === 'null') {
      return
    }
    let alive = true
    void requestCnb(JSON.parse(key)).then(
      (data) => {
        if (alive) {
          set({ key, revision, data })
        }
      },
      (error) => {
        if (alive) {
          set({ key, revision, error: String(error.message ?? error) })
        }
      }
    )
    return () => {
      alive = false
    }
  }, [key, revision])
  return state?.key === key && state.revision === revision ? state : {}
}
export function openCnbWorkspace(repo: string, kind: CnbKind, number: string) {
  useAppStore.getState().openModal('new-workspace-composer', {
    prefilledName: `cnb-${kind === 'pulls' ? 'pr-' : ''}${number}`,
    cnbReferenceUrl: `https://cnb.cool/${repo.split('/').map(encodeURIComponent).join('/')}/-/${kind}/${number}`,
    telemetrySource: 'sidebar'
  })
}
