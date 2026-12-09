// npm's age settings refuse versions newer than they allow, so an npm update can fail on a new release.

import { runProcess } from '@orca/process-host'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { AGENT_CLI_PRODUCT_NAMES } from '../../shared/agent-launch/installation/agent-cli-product-names'
import { englishTranslate } from '../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import { resolveWindowsCommand } from '../windows/windows-command-paths'

// Read only after a failed update, so a slow npm delays its failure view by at most this.
const NPM_CONFIG_READ_MS = 5_000

type NpmAgeGate = { setting: 'min-release-age'; days: number } | { setting: 'before'; date: string }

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

/** The age setting the npm on `env`'s PATH applies to installs; null when none is set or npm can't say. */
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
  // npm lets `before` win when both are set in one source, and `config get` can't name sources.
  if (!Number.isNaN(cutoff)) {
    return { setting: 'before', date: new Date(cutoff).toISOString().slice(0, 10) }
  }
  const days = Number(minReleaseAge)
  return minReleaseAge !== null && days > 0 ? { setting: 'min-release-age', days } : null
}

/**
 * Names the npm age setting that may have refused the update's release, in this host's UI language as
 * the failure view's other notes are; empty when none is set.
 */
export function npmAgeGateNote(agent: AgentCliUpdateAgent, gate: NpmAgeGate | null): string {
  if (!gate) {
    return ''
  }
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const product = AGENT_CLI_PRODUCT_NAMES[agent]
  return gate.setting === 'min-release-age'
    ? translate(
        'agentCliUpdate.npmMinReleaseAge',
        'Your npm config sets min-release-age={{days}}, which blocks versions published in the last {{days}} days; the latest {{agent}} release may be too new.',
        { days: gate.days, agent: product }
      )
    : translate(
        'agentCliUpdate.npmBefore',
        'Your npm config sets before={{date}}, which blocks versions published after that date; the latest {{agent}} release may be too new.',
        { date: gate.date, agent: product }
      )
}
