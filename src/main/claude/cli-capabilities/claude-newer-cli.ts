import { compareAppVersions, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { BoundedMap } from '#shared/collections/bounded-map'
import { onAgentCliUpdateFinished } from '../../agent-cli-update/agent-cli-update-events'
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

export type NewerClaudeCheck = {
  check: (running: RunningClaude) => Promise<boolean>
  /** An update was verified, also one Orca did not run: earlier reads no longer count. */
  noteUpdated: () => void
  /** Stops following updates; call it once the chats that ask are closed. */
  dispose: () => void
}

/** Whether a start now would run a newer Claude than the running one. When either version can't be
 *  read, yes for one agent per chat and program, so a refusal never restarts the same one again. */
export function createNewerClaudeCheck(
  deps: ClaudeEnvDeps & {
    cliFlags: Pick<ClaudeCliFlagSupport, 'installed' | 'noteCliUpdateFinished'>
  }
): NewerClaudeCheck {
  const unread = new BoundedMap<string, { program: string; generation: string }>({ maxEntries: 64 })
  const noteUpdated = () => {
    unread.clear()
    deps.cliFlags.noteCliUpdateFinished()
  }
  const dispose = onAgentCliUpdateFinished((agent) => {
    if (agent === 'claude') {
      noteUpdated()
    }
  })
  const installed = async (cwd: string) => {
    const sources = await resolveClaudeChildEnvSources({
      ...deps,
      resolveWorkingDirectory: () => cwd
    })
    const { command, prefixArgs } = sources
    const env = await claudeProbeEnvAsync(sources)
    return deps.cliFlags.installed({ command, prefixArgs, cwd, env })
  }
  const check = async ({ sessionId, generation, version, cwd }: RunningClaude) => {
    const next = await installed(cwd).catch(() => ({ program: '', version: null }))
    if (version && isValidAppVersion(version) && next.version) {
      return compareAppVersions(next.version, version) > 0
    }
    const last = unread.get(sessionId)
    if (last?.program === next.program && last.generation !== generation) {
      return false
    }
    unread.set(sessionId, { program: next.program, generation })
    return true
  }
  return { check, noteUpdated, dispose }
}
