import type {
  CodexHookPassWorkerRequest,
  CodexHookPassWorkerResult
} from '../../hooks/installation/codex-hook-pass-worker'
import type { AgentHookFootprint } from '../../../agent-hooks/installation/agent-hook-footprint-file'
import type { LocalAgentHookAccountPaths } from '../../../agent-hooks/installation/local-agent-hook-footprint'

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
  | { id: number; kind: 'agentHookFootprint'; paths: LocalAgentHookAccountPaths }

export type CodexProjectTrustWorkerFailure = { name: string; message: string; code?: string }

export type CodexProjectTrustWorkerResponse =
  | {
      id: number
      ok: true
      configFiles?: string[]
      hookPass?: CodexHookPassWorkerResult
      hookFootprint?: AgentHookFootprint
    }
  | { id: number; ok: false; error: CodexProjectTrustWorkerFailure }
