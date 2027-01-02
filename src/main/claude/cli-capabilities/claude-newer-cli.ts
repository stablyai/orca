import { compareAppVersions, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { BoundedMap } from '#shared/collections/bounded-map'
import { onAgentCliUpdateFinished } from '../../agent-cli-update/agent-cli-update-events'
import {
  claudeProbeEnvAsync,
  resolveClaudeChildEnvSources,
  type ClaudeEnvDeps
} from '../structured/launch/claude-structured-child-env'
import { INSTALLED_VERSION_TTL_MS, type ClaudeCliFlagSupport } from './claude-cli-flag-support'

export type RunningClaude = {
  sessionId: string
  /** Absent until the chat's agent attaches. */
  generation: string | undefined
  version: string | null
  cwd: string
}

export type NewerClaudeCheck = {
  check: (running: RunningClaude) => Promise<boolean | 'unknown'>
  /** An update was verified, also one Orca did not run: earlier reads no longer count. */
  noteUpdated: () => void
  /** Stops following updates; call it once the chats that ask are closed. */
  dispose: () => void
}

/** Whether a start now would run a newer Claude than the running one. When either version can't be
 *  read, unknown for one agent per chat and program, then no, so a refusal never restarts the same
 *  one again. */
export function createNewerClaudeCheck(
  deps: ClaudeEnvDeps & {
    cliFlags: Pick<ClaudeCliFlagSupport, 'installed' | 'noteCliUpdateFinished'>
  }
): NewerClaudeCheck {
  const unread = new BoundedMap<string, { program: string; generation: string }>({ maxEntries: 64 })
  const reads = new BoundedMap<string, ReturnType<typeof deps.cliFlags.installed>>({
    maxEntries: 64
  })
  const noteUpdated = () => {
    unread.clear()
    reads.clear()
    deps.cliFlags.noteCliUpdateFinished()
  }
  const dispose = onAgentCliUpdateFinished((agent) => {
    if (agent === 'claude') {
      noteUpdated()
    }
  })
  const lookup = async (cwd: string) => {
    const sources = await resolveClaudeChildEnvSources({
      ...deps,
      resolveWorkingDirectory: () => cwd
    })
    const { command, prefixArgs } = sources
    const env = await claudeProbeEnvAsync(sources)
    return deps.cliFlags.installed({ command, prefixArgs, cwd, env })
  }
  const installed = async (cwd: string): ReturnType<typeof deps.cliFlags.installed> => {
    const previous = reads.get(cwd)
    if (previous) {
      const last = await previous
      if (reads.get(cwd) !== previous) {
        return installed(cwd)
      }
      if (last.current()) {
        return last
      }
    }
    const read = lookup(cwd)
      .catch(() => ({ program: '', version: null }))
      .then((result) => {
        if (result.version !== null) {
          return result
        }
        // Retry discovery before the longer failed-probe cache expires: the binary may change.
        const until = Date.now() + INSTALLED_VERSION_TTL_MS
        return { ...result, current: () => Date.now() < until }
      })
    reads.set(cwd, read)
    return read
  }
  const check = async ({ sessionId, generation, version, cwd }: RunningClaude) => {
    const next = await installed(cwd)
    if (version && isValidAppVersion(version) && next.version) {
      return compareAppVersions(next.version, version) > 0
    }
    const last = unread.get(sessionId)
    if (generation && last?.program === next.program && last.generation !== generation) {
      return false
    }
    if (generation) {
      unread.set(sessionId, { program: next.program, generation })
    }
    return 'unknown'
  }
  return { check, noteUpdated, dispose }
}
