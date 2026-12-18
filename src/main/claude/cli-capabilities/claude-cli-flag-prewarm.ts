import { homedir } from 'node:os'
import { existingAgentSessionDirectory } from '../../runtime/agent-session/launch/agent-session-launch-directory'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { AgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store'
import type { ClaudeCliFlagSupport } from './claude-cli-flag-support'
import {
  claudeProbeEnvAsync,
  resolveClaudeChildEnvSources,
  type ClaudeEnvDeps
} from '../structured/launch/claude-structured-child-env'

const MAX_PREWARMED_FOLDERS = 4

// Probe home and stored local chat folders; cwd-specific shims may select different CLIs.
export async function prewarmClaudeCliFlags(
  deps: ClaudeEnvDeps & {
    cliFlags: Pick<ClaudeCliFlagSupport, 'prewarm'>
    resolveWorkspacePath: (workspaceId: string) => Promise<string>
    store: Pick<AgentSessionRecordStore, 'listVisibleSessionIds' | 'getRecord'>
  }
): Promise<void> {
  try {
    const sources = await resolveClaudeChildEnvSources(deps)
    const env = await claudeProbeEnvAsync(sources)
    const prewarm = (cwd: string) =>
      deps.cliFlags.prewarm({ command: sources.command, prefixArgs: sources.prefixArgs, cwd, env })
    const checked = new Set([homedir()])
    prewarm(homedir())
    for (const sessionId of deps.store.listVisibleSessionIds()) {
      if (checked.size >= MAX_PREWARMED_FOLDERS) {
        break
      }
      const record = deps.store.getRecord(sessionId)
      if (
        record?.provider === 'claude' &&
        record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
        record.location.wslDistro === null &&
        record.launchDirectory &&
        !checked.has(record.launchDirectory)
      ) {
        checked.add(record.launchDirectory)
        const cwd = await existingAgentSessionDirectory(deps, record).catch(() => null)
        if (cwd) {
          prewarm(cwd)
        }
      }
    }
  } catch {
    // A launch probes for itself; this only saves it the wait.
  }
}
