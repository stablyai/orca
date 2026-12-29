import type { Repo } from '#shared/repository/repo-types'
import {
  applyCanonicalProjectOrder,
  getCanonicalProjectOrderKey,
  type ProjectOrderFileState,
  type RecordProjectOrderFileResult
} from '#shared/project-order-file/canonical-project-order'

const EMPTY_ORDER: readonly string[] = []

type ActiveProjectOrder = Pick<ProjectOrderFileState, 'status' | 'projects'>

let activeProvider: (() => ActiveProjectOrder) | null = null
let activeRecorder:
  | ((orderedKeys: readonly string[]) => Promise<RecordProjectOrderFileResult>)
  | null = null

export function setActiveCanonicalProjectOrderProvider(
  provider: (() => ActiveProjectOrder) | null
): () => void {
  activeProvider = provider
  return () => {
    if (activeProvider === provider) {
      activeProvider = null
    }
  }
}

export function setActiveCanonicalProjectOrderRecorder(
  recorder: ((orderedKeys: readonly string[]) => Promise<RecordProjectOrderFileResult>) | null
): () => void {
  activeRecorder = recorder
  return () => {
    if (activeRecorder === recorder) {
      activeRecorder = null
    }
  }
}

export function getActiveCanonicalProjectOrder(): readonly string[] {
  return activeProvider ? activeProvider().projects : EMPTY_ORDER
}

export function projectReposWithActiveCanonicalOrder<T extends Repo>(
  visibleRepos: readonly T[],
  scopeToVisible: boolean
): {
  repos: readonly T[]
  canonicalProjectOrder: string[]
  canonicalProjectOrderActive: boolean
} {
  const active = getActiveCanonicalProjectOrder()
  const allowed = scopeToVisible ? new Set(visibleRepos.map(getCanonicalProjectOrderKey)) : null
  const canonicalProjectOrder = allowed ? active.filter((key) => allowed.has(key)) : [...active]
  return {
    repos: applyCanonicalProjectOrder(visibleRepos, canonicalProjectOrder),
    canonicalProjectOrder,
    canonicalProjectOrderActive: activeProvider?.().status === 'ok'
  }
}

export async function recordActiveCanonicalProjectOrder(
  orderedKeys: readonly string[]
): Promise<RecordProjectOrderFileResult | null> {
  if (!activeRecorder) {
    return null
  }
  return activeRecorder(orderedKeys)
}

export async function recordCanonicalOrderIfApplied<T extends { status: string }>(
  result: T,
  canonicalOrderedKeys?: readonly string[]
): Promise<T> {
  if (result.status === 'applied' && canonicalOrderedKeys) {
    await recordActiveCanonicalProjectOrder(canonicalOrderedKeys)
  }
  return result
}
