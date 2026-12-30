import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { BoundedMap } from '#shared/collections/bounded-map'
import { launchedAgentCliOwner } from '../../agent-cli-update/agent-cli-own-install'
import {
  claudeProbeEnvAsync,
  resolveClaudeChildEnvSources,
  type ClaudeEnvDeps
} from '../structured/launch/claude-structured-child-env'
import type { ClaudeCliFlagSupport } from './claude-cli-flag-support'

export type RunningClaude = {
  sessionId: string
  generation: string
  version: string | null
  cwd: string
}

/** Whether a start now would run a newer Claude than the running one. When either version can't be
 *  read, yes for one agent per chat and program, so a refusal never restarts the same one again. */
export function createNewerClaudeCheck(
  deps: ClaudeEnvDeps & { cliFlags: Pick<ClaudeCliFlagSupport, 'installed'> }
): (running: RunningClaude) => Promise<boolean> {
  const unread = new BoundedMap<string, { program: string; generation: string }>({ maxEntries: 64 })
  const installed = async (cwd: string) => {
    const sources = await resolveClaudeChildEnvSources({
      ...deps,
      resolveWorkingDirectory: () => cwd
    })
    const { command, prefixArgs, configuredProgram } = sources
    const custom = configuredProgram !== undefined
    const owner = await launchedAgentCliOwner({ command, prefixArgs, custom })
    const launch = { command, prefixArgs, cwd, env: await claudeProbeEnvAsync(sources) }
    // A wrapper or a version manager's shim stays the same file when the Claude behind it changes.
    return deps.cliFlags.installed(launch, owner === 'unknown')
  }
  return async ({ sessionId, generation, version, cwd }) => {
    const next = await installed(cwd).catch(() => ({ program: '', version: null }))
    if (version && next.version) {
      return compareAppVersions(next.version, version) > 0
    }
    const last = unread.get(sessionId)
    if (last?.program === next.program && last.generation !== generation) {
      return false
    }
    unread.set(sessionId, { program: next.program, generation })
    return true
  }
}
