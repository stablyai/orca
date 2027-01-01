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
  const reads = new BoundedMap<string, Awaited<ReturnType<typeof deps.cliFlags.installed>>>({
    maxEntries: 64
  })
  const noteUpdated = () => {
    unread.clear()
    deps.cliFlags.noteCliUpdateFinished()
  }
  const dispose = onAgentCliUpdateFinished((agent) => {
    if (agent === 'claude') {
      noteUpdated()
    }
  })
  // Every message of every chat in a folder asks; only a read that no longer counts costs anything.
  const installed = async (cwd: string) => {
    const last = reads.get(cwd)
    if (last?.current()) {
      return last
    }
    const sources = await resolveClaudeChildEnvSources({
      ...deps,
      resolveWorkingDirectory: () => cwd
    })
    const { command, prefixArgs } = sources
    const env = await claudeProbeEnvAsync(sources)
    const read = await deps.cliFlags.installed({ command, prefixArgs, cwd, env })
    reads.set(cwd, read)
    return read
  }
  const check = async ({ sessionId, generation, version, cwd }: RunningClaude) => {
    const next = await installed(cwd).catch(() => ({ program: '', version: null }))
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
