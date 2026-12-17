// npm's age settings refuse versions newer than they allow, so an npm update can fail on a new release.
// Read once npm has refused a release for its date, so the setting named is the one that did it.

import { runProcess } from '@orca/process-host'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { AGENT_CLI_PRODUCT_NAMES } from '../../shared/agent-launch/installation/agent-cli-product-names'
import { englishTranslate } from '../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import { resolveWindowsCommand } from '../windows/windows-command-paths'

// Read only after npm refused a release for its date, so a slow npm delays that failure view by at most this.
const NPM_CONFIG_READ_MS = 5_000

type NpmAgeGate = { days: number | null; date: string | null }

// Only single keys: `npm config list` can print registry tokens.
async function readNpmConfig(
  key: 'min-release-age' | 'before',
  env: Record<string, string>,
  cwd: string
): Promise<string | null> {
  try {
    const result = await runProcess({
      // A bare name finds only npm.exe on Windows; installs ship npm.cmd.
      program: resolveWindowsCommand('npm', env),
      args: ['config', 'get', key],
      cwd,
      env,
      timeoutMs: NPM_CONFIG_READ_MS,
      maxOutputBytes: 1024
    })
    const value = result.code === 0 && !result.timedOut ? result.stdout.trim() : ''
    // npm 11 prints an unset key as null, npm 10 as undefined.
    return value === '' || value === 'null' || value === 'undefined' ? null : value
  } catch {
    return null
  }
}

/** The age settings of the npm on `env`'s PATH; null when neither is set or npm can't say. */
export async function readNpmAgeGate(
  env: Record<string, string>,
  cwd: string
): Promise<NpmAgeGate | null> {
  const [minReleaseAge, before] = await Promise.all([
    readNpmConfig('min-release-age', env, cwd),
    readNpmConfig('before', env, cwd)
  ])
  // npm reads a bare `before` date as UTC midnight and prints it as a local Date string.
  const cutoff = before === null ? Number.NaN : Date.parse(before)
  const days = Number(minReleaseAge)
  // Which of the two npm applies depends on the config source each came from, which `config get` hides.
  const gate = {
    days: minReleaseAge !== null && days > 0 ? days : null,
    date: Number.isNaN(cutoff) ? null : new Date(cutoff).toISOString().slice(0, 10)
  }
  return gate.days === null && gate.date === null ? null : gate
}

/** Names the npm age setting that refused the release, in this host's UI language; empty when npm names none. */
export function npmAgeGateNote(agent: AgentCliUpdateAgent, gate: NpmAgeGate | null): string {
  if (!gate) {
    return ''
  }
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const settings = [
    gate.days !== null && `min-release-age=${gate.days}`,
    gate.date !== null && `before=${gate.date}`
  ].filter(Boolean)
  return translate(
    'agentCliUpdate.npmReleaseTooNew',
    'Your npm config sets {{settings}}, which keeps npm from installing releases that are too new, and the latest {{agent}} release is. To update now, change that setting.',
    { settings: settings.join(', '), agent: AGENT_CLI_PRODUCT_NAMES[agent] }
  )
}
