import type { OpenCodeWslRuntime } from '../ai-vault/scanners/opencode/reader-transport/session-scanner-opencode-wsl-runtime'
import type { AgentTokenUsageDaily } from '../../shared/telemetry/schemas/telemetry-agent-token-usage-schema'
import type { UsageWorktreeRef } from './worktree-attribution/usage-worktree-metadata'

export type UsageWorktreeCatalog = {
  repoIds: string[]
  worktreesByRepo: [string, UsageWorktreeRef[]][]
}

export type UsageTelemetryHost = {
  isEnabled(): Promise<boolean>
  capture(totals: AgentTokenUsageDaily): Promise<boolean>
}

export type AntigravityWslSources = {
  confirmed: boolean
  homes: string[]
  readers: OpenCodeWslRuntime[]
}

export type UsageStoreHost = {
  signal: AbortSignal
  userDataPath: string
  readCatalog(): Promise<UsageWorktreeCatalog>
  claudeProfileDirs(): Promise<string[]>
  antigravityWslSources?(waitForReady: boolean, signal: AbortSignal): Promise<AntigravityWslSources>
  openCodeAccountDataDirs(): Promise<string[]>
  telemetry: UsageTelemetryHost
}
