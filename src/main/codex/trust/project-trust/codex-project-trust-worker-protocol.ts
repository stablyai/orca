import type {
  CodexHookPassWorkerRequest,
  CodexHookPassWorkerResult
} from '../../hooks/installation/codex-hook-pass-worker'
import type {
  CodexHookRemovalRequest,
  CodexHookRemovalResult
} from '../../hooks/installation/codex-hook-removal-request'

export type CodexProjectTrustWorkerRequest =
  | {
      id: number
      kind: 'grant'
      configFiles: readonly string[]
      workspacePath: string
      ledgerPath: string
    }
  | { id: number; kind: 'listOwnedConfigs'; projectPath: string; ledgerPath: string }
  | { id: number; kind: 'removeOwned'; configPath: string; projectPath: string; ledgerPath: string }
  | { id: number; kind: 'removeAntigravityOwned'; workspacePath: string; ledgerPath: string }
  | ({ id: number; kind: 'hookPass' } & CodexHookPassWorkerRequest)
  | { id: number; kind: 'hookRemoval'; removal: CodexHookRemovalRequest }

export type CodexProjectTrustWorkerFailure = { name: string; message: string; code?: string }

export type CodexProjectTrustWorkerResponse =
  | {
      id: number
      ok: true
      configFiles?: string[]
      hookPass?: CodexHookPassWorkerResult
      hookRemoval?: CodexHookRemovalResult
    }
  | { id: number; ok: false; error: CodexProjectTrustWorkerFailure }
