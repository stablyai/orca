import type { OrcaCloudSignInProgress } from '../../../shared/orca-profiles/orca-profiles'

type ProgressListener = (progress: OrcaCloudSignInProgress | null) => void

// Only the newest attempt owns progress; late updates from older attempts are ignored.
let current: {
  attempt: number
  link: string | null
  cancel: () => void
  provider?: 'kt-identity'
  userCode?: string
  expiresAt?: number
} | null = null
const listeners = new Set<ProgressListener>()

function snapshot(): OrcaCloudSignInProgress | null {
  return current
    ? {
        link: current.link,
        ...(current.provider ? { provider: current.provider } : {}),
        ...(current.userCode ? { userCode: current.userCode } : {}),
        ...(current.expiresAt ? { expiresAt: current.expiresAt } : {})
      }
    : null
}

function update(next: typeof current): void {
  current = next
  const progress = snapshot()
  for (const listener of listeners) {
    try {
      listener(progress)
    } catch (error) {
      console.warn('[orca-profiles] Sign-in progress listener failed:', error)
    }
  }
}

export function getOrcaCloudSignInProgress(): OrcaCloudSignInProgress | null {
  return snapshot()
}

export function onOrcaCloudSignInProgressChanged(listener: ProgressListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function startOrcaCloudSignInProgress(
  attempt: number,
  cancel: () => void,
  options: { provider?: 'kt-identity' } = {}
): void {
  update({ attempt, link: null, cancel, ...options })
}

export function setOrcaCloudSignInApproval(
  attempt: number,
  approval: { userCode: string; expiresAt: number }
): void {
  if (current?.attempt === attempt) {
    update({ ...current, ...approval })
  }
}

export function setOrcaCloudSignInLink(attempt: number, link: string | null): void {
  if (current?.attempt === attempt && current.link !== link) {
    update({ ...current, link })
  }
}

export function endOrcaCloudSignInProgress(attempt?: number): void {
  if (current && (attempt === undefined || current.attempt === attempt)) {
    update(null)
  }
}

export function cancelOrcaCloudSignIn(): void {
  current?.cancel()
}
