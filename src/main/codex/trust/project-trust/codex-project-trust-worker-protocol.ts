import type { CodexManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type {
  CodexHookPassWorkerRequest,
  CodexHookPassWorkerResult
} from '../../hooks/installation/codex-hook-pass-worker'

export type NamedCodexHomeGuard = {
  account: CodexManagedAccount
  managedAccountsRoot: string
  systemHome: string
  /** Config-only probes verify directory ownership without requiring an active login. */
  ownershipOnly?: true
}

export type CodexProjectTrustWorkerRequest =
  | { id: number; kind: 'homeOverride'; env: NodeJS.ProcessEnv }
  | { id: number; kind: 'mirrorResources'; guard: NamedCodexHomeGuard }
  | {
      id: number
      kind: 'grant'
      directoryId?: string
      configFiles: readonly string[]
      workspacePath: string
      ledgerPath: string
    }
  | { id: number; kind: 'listOwnedConfigs'; projectPath: string; ledgerPath: string }
  | {
      id: number
      kind: 'removeOwned'
      absentCheckout?: { path: string; expiresAt: number }
      configPath: string
      projectPath: string
      ledgerPath: string
    }
  | { id: number; kind: 'listAntigravityOwned'; workspacePath: string; ledgerPath: string }
  | {
      id: number
      kind: 'removeAntigravityOwned'
      absentCheckout?: { path: string; expiresAt: number }
      workspacePath: string
      ledgerPath: string
      settingsPath: string
    }
  | { id: number; kind: 'idle' }
  | ({ id: number; kind: 'hookPass' } & CodexHookPassWorkerRequest)

export type CodexProjectTrustWorkerFailure = { name: string; message: string; code?: string }

export type CodexProjectTrustWorkerResponse =
  | {
      id: number
      ok: true
      homeOverride?: boolean
      configFiles?: string[]
      hookPass?: CodexHookPassWorkerResult
    }
  | { id: number; ok: false; error: CodexProjectTrustWorkerFailure }
