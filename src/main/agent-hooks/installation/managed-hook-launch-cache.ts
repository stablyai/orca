import { stat } from 'node:fs/promises'
import { dedupeInFlightRun } from '#shared/concurrency/in-flight-run-dedupe'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '#shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentLaunchProfileSettings } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { hasClaudeHookPlugin } from '../../claude/hooks/claude-hook-plugin'
import { getConfigPath as claudeConfigPath } from '../../claude/hooks/hook-settings'
import type { probeClaudeHookVersion } from '../../claude/cli-capabilities/claude-hook-event-versions'
import { getDshManagedHooksPath } from '../../dsh/hook-settings'
import { hermesLaunchHookFiles } from '../../hermes/hook-service'
import { getMuseManagedHooksPath } from '../../muse/hook-settings'
import { lastHookOutcome } from './managed-agent-hook-status-report'
import { collectManagedScriptPaths } from './scripts/managed-hook-script-write'

type RecentInstall = {
  status: AgentHookInstallStatus
  scripts: string[]
  stamp: string
  until: number
}
type Results = AgentHookInstallStatus[]
const recent = new WeakMap<AgentLaunchProfileSettings, Map<AgentHookTarget, RecentInstall>>()
export const claudeLaunchVersions = new WeakMap<
  AgentHookInstallStatus,
  Awaited<ReturnType<typeof probeClaudeHookVersion>>
>()
let pending = new WeakMap<AgentLaunchProfileSettings, Map<string, Promise<Results>>>()

export function clearPendingHookInstalls(): void {
  pending = new WeakMap()
}

async function installStamp(
  status: AgentHookInstallStatus,
  scripts: readonly string[],
  settings: AgentLaunchProfileSettings,
  claudeHome: () => string | null | undefined,
  hermesProfile?: string | null
): Promise<string | null> {
  try {
    if (status.agent === 'claude' && !(await claudeLaunchVersions.get(status)?.current())) {
      return null
    }
    const paths =
      status.agent === 'hermes'
        ? await hermesLaunchHookFiles(settings, hermesProfile)
        : [status.configPath, ...(status.additionalConfigPaths ?? []), ...scripts]
    if (paths[0] !== status.configPath) {
      return null
    }
    if (status.agent === 'dsh') {
      paths.push(getDshManagedHooksPath())
    } else if (status.agent === 'muse') {
      paths.push(getMuseManagedHooksPath())
    }
    const profile = status.agent === 'claude' && claudeHome()
    if (profile) {
      paths.push(claudeConfigPath(undefined, profile))
    }
    const files = await Promise.all(paths.map((path) => stat(path)))
    return JSON.stringify(
      files.map((f, i) => [paths[i], f.dev, f.ino, f.size, f.ctimeMs, f.mtimeMs])
    )
  } catch {
    return null
  }
}

// A failed or skipped launch may share work in flight, but cannot suppress a retry.
export function reuseTerminalHookInstall({
  agent,
  settings,
  shouldContinue,
  enqueue,
  claudeHome,
  hermesProfile,
  install
}: {
  agent: AgentHookTarget
  settings: AgentLaunchProfileSettings
  shouldContinue: () => boolean
  claudeHome: () => string | null | undefined
  hermesProfile?: string | null
  enqueue: (run: () => Promise<Results>, changed: () => boolean) => Promise<Results>
  install: () => Promise<{ results: Results; profileReady: boolean }>
}): Promise<Results> {
  const runs = pending.get(settings) ?? new Map<string, Promise<Results>>()
  pending.set(settings, runs)
  function run() {
    let reused = false
    return enqueue(
      async () => {
        const installs = recent.get(settings) ?? new Map<AgentHookTarget, RecentInstall>()
        const prior = installs.get(agent)
        if (
          prior &&
          prior.until > Date.now() &&
          lastHookOutcome(agent) === prior.status &&
          (agent !== 'claude' || (await hasClaudeHookPlugin())) &&
          (await installStamp(prior.status, prior.scripts, settings, claudeHome, hermesProfile)) ===
            prior.stamp &&
          shouldContinue()
        ) {
          reused = true
          return [prior.status]
        }
        installs.delete(agent)
        const { result, scripts } = await collectManagedScriptPaths(install)
        const { results, profileReady } = result
        const status = results[0]
        if (status?.state === 'installed' && profileReady && shouldContinue()) {
          const stamp = await installStamp(status, scripts, settings, claudeHome, hermesProfile)
          if (stamp) {
            installs.set(agent, { status, scripts, stamp, until: Date.now() + 30_000 })
            recent.set(settings, installs)
          }
        }
        return results
      },
      () => !reused
    )
  }
  // A concurrent Hermes terminal may select another profile, even with identical settings.
  return agent === 'hermes' ? run() : dedupeInFlightRun(runs, agent, run)
}
