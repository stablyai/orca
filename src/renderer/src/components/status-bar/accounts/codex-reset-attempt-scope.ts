import { visibleAccountHostId } from '@/lib/workspace/ownership/visible-account-surface'
import { readOwnerAccounts } from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '../../../store/index'

export type CodexResetActionSurface = 'status-bar' | 'settings'

// Why: keyed remounts on host switch replace the hook instance while an older reset is still pending.
const latestScopeBySurface = new Map<CodexResetActionSurface, string>()

export function recordCodexResetSurfaceScope(
  surface: CodexResetActionSurface,
  accountScopeKey: string
): void {
  latestScopeBySurface.set(surface, accountScopeKey)
}

export function readActiveLocalCodexAccountId(
  settings:
    | {
        activeCodexManagedAccountId?: string | null
        activeCodexManagedAccountIdsByRuntime?: { host?: string | null }
      }
    | null
    | undefined
): string | null {
  return (
    settings?.activeCodexManagedAccountIdsByRuntime?.host ??
    settings?.activeCodexManagedAccountId ??
    null
  )
}

export function readVisibleCodexResetHostId(): ExecutionHostId | null | undefined {
  const state = useAppStore.getState()
  return state ? visibleAccountHostId(state) : undefined
}

export function isCodexResetAttemptScopeCurrent(params: {
  mounted: boolean
  surface: CodexResetActionSurface
  hostEnvironmentId: string | null
  attemptAccountScopeKey: string
  latestMountedScopeKey: string
  startVisibleHostId: ExecutionHostId | null | undefined
}): boolean {
  if (params.mounted) {
    return (
      params.latestMountedScopeKey === params.attemptAccountScopeKey &&
      latestScopeBySurface.get(params.surface) === params.attemptAccountScopeKey
    )
  }
  if (latestScopeBySurface.get(params.surface) !== params.attemptAccountScopeKey) {
    return false
  }
  if (readVisibleCodexResetHostId() !== params.startVisibleHostId) {
    return false
  }
  if (params.hostEnvironmentId === null) {
    const settings = useAppStore.getState()?.settings
    if (
      settings !== undefined &&
      `local:${readActiveLocalCodexAccountId(settings) ?? ''}` !== params.attemptAccountScopeKey
    ) {
      return false
    }
  } else {
    const liveSnapshot = readOwnerAccounts(params.hostEnvironmentId)?.snapshot
    if (
      liveSnapshot &&
      `${params.hostEnvironmentId}:${liveSnapshot.codex.activeAccountId ?? ''}` !==
        params.attemptAccountScopeKey
    ) {
      return false
    }
  }
  return true
}
