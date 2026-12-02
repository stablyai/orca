import type {
  CodexHookFileTask,
  CodexHookFileTaskResult
} from '../../hooks/reconciliation/codex-hook-file-task'
import type {
  CapturedFileObservation,
  ObservedFileContent
} from '../../../filesystem/file-content-observation'
import type {
  CodexHookPassWorkerRequest,
  CodexHookPassWorkerResult
} from '../../hooks/installation/codex-hook-pass-worker'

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
  | {
      id: number
      kind: 'hookFileTask'
      task: CodexHookFileTask
      observation: CapturedFileObservation | null
    }

export type CodexProjectTrustWorkerFailure = { name: string; message: string; code?: string }

export type CodexProjectTrustWorkerResponse =
  | {
      id: number
      ok: true
      configFiles?: string[]
      hookPass?: CodexHookPassWorkerResult
      hookFileTask?: {
        result: CodexHookFileTaskResult
        observation?: { matches: boolean; files: ObservedFileContent[] }
      }
    }
  | { id: number; ok: false; error: CodexProjectTrustWorkerFailure }
