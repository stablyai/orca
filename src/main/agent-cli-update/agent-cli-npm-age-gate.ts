// npm's age settings refuse versions newer than they allow, so an npm update can fail on a new release.
// Read once npm has refused a release for its date, so the setting named is the one that did it.

import { runProcess } from '@orca/process-host'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { AGENT_CLI_PRODUCT_NAMES } from '../../shared/agent-launch/installation/agent-cli-product-names'
import { englishTranslate } from '../../shared/i18n/english-translate'
import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import { resolveWindowsCommandAsync } from '../windows/windows-command-paths'

// Read only after npm refused a release for its date, so a slow npm delays that failure view by at most this.
const NPM_CONFIG_READ_MS = 5_000
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/
const AGE_GATE_NOTARGET =
  /^notarget No matching version found for ((?:@[^/\s@]+\/)?[^/\s@]+)@.+ with a date before /
const NPM_INSTALL_SUBCOMMAND =
  /^(?:install|i|in|ins|inst|insta|instal|isnt|isnta|isntal|isntall|add|update|up|upgrade|udpate)$/
const NPM_VALUE_FLAGS = new Set([
  '-C',
  '-w',
  '--auth-type',
  '--before',
  '--cache',
  '--cafile',
  '--color',
  '--cpu',
  '--fetch-retries',
  '--fetch-retry-factor',
  '--fetch-retry-maxtimeout',
  '--fetch-retry-mintimeout',
  '--fetch-timeout',
  '--globalconfig',
  '--https-proxy',
  '--include',
  '--install-strategy',
  '--libc',
  '--location',
  '--loglevel',
  '--logs-dir',
  '--logs-max',
  '--min-release-age',
  '--noproxy',
  '--omit',
  '--os',
  '--otp',
  '--prefix',
  '--proxy',
  '--registry',
  '--scope',
  '--tag',
  '--userconfig',
  '--workspace'
])

type NpmAgeGate = { days: number | null; date: string | null }
export type AgeGateRefusal = { pkg: string; requested: string[] }

function tokenizeNpmCommand(command: string): string[] {
  return command.match(/"[^"]*"|'[^']*'|\S+/g) ?? []
}

function requestedPackagesFromNpmCommand(command: string): string[] {
  const tokens = tokenizeNpmCommand(command)
  if (tokens[0] !== 'npm') {
    return []
  }
  let subcommandIndex = -1
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '--') {
      return []
    }
    if (token.startsWith('-')) {
      if (!token.includes('=') && NPM_VALUE_FLAGS.has(token)) {
        i++
      }
      continue
    }
    subcommandIndex = i
    break
  }
  if (subcommandIndex === -1 || !NPM_INSTALL_SUBCOMMAND.test(tokens[subcommandIndex])) {
    return []
  }
  const pkgs: string[] = []
  let afterDoubleDash = false
  for (let i = subcommandIndex + 1; i < tokens.length; i++) {
    const token = tokens[i]
    if (!afterDoubleDash && token === '--') {
      afterDoubleDash = true
      continue
    }
    if (!afterDoubleDash && token.startsWith('-')) {
      if (!token.includes('=') && NPM_VALUE_FLAGS.has(token)) {
        i++
      }
      continue
    }
    const clean = token.replace(/^(['"])(.*)\1$/, '$2')
    const nameMatch = /^((?:@[^/\s@]+\/)?[^/\s@]+)(?:@.+)?$/.exec(clean)
    if (nameMatch && NPM_PACKAGE.test(nameMatch[1])) {
      pkgs.push(nameMatch[1])
    }
  }
  return pkgs
}

/** Packages refused by npm's age-gate (`notarget ... with a date before ...`), with the command's requested packages. */
export function ageGateRefusals(
  failures: readonly { command: string; errors: readonly string[] }[],
  output: string,
  scanOutput: boolean
): AgeGateRefusal[] {
  const refusals: AgeGateRefusal[] = []
  const seen = new Set<string>()
  for (const failure of failures) {
    const requested = requestedPackagesFromNpmCommand(failure.command)
    for (const line of failure.errors) {
      const match = AGE_GATE_NOTARGET.exec(line)
      if (match && !seen.has(match[1])) {
        seen.add(match[1])
        refusals.push({ pkg: match[1], requested })
      }
    }
  }
  if (refusals.length === 0 && scanOutput) {
    for (const rawLine of stripAnsiEscapeSequences(output).split(/\r?\n/)) {
      const line = rawLine.replace(/^\s*npm (?:error|ERR!) /, '')
      const match = AGE_GATE_NOTARGET.exec(line)
      if (match && !seen.has(match[1])) {
        seen.add(match[1])
        refusals.push({ pkg: match[1], requested: [] })
      }
    }
  }
  return refusals
}

// Only single keys: `npm config list` can print registry tokens.
async function readNpmConfig(
  key: 'min-release-age' | 'before',
  env: Record<string, string>,
  cwd: string
): Promise<string | null> {
  try {
    const result = await runProcess({
      // A bare name finds only npm.exe on Windows; installs ship npm.cmd.
      program: await resolveWindowsCommandAsync('npm', env),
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

/** Names the npm age setting that refused the release or a dependency, in this host's UI language; empty when npm names none. */
export function npmAgeGateNote(
  agent: AgentCliUpdateAgent,
  gate: NpmAgeGate | null,
  dependency?: string
): string {
  if (!gate) {
    return ''
  }
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const settings = [
    gate.days !== null && `min-release-age=${gate.days}`,
    gate.date !== null && `before=${gate.date}`
  ]
    .filter(Boolean)
    .join(', ')
  const product = AGENT_CLI_PRODUCT_NAMES[agent]
  if (dependency) {
    return translate(
      'agentCliUpdate.npmDependencyTooNew',
      'Your npm config sets {{settings}}, which keeps npm from installing releases that are too new, and a package needed to update {{agent}} ({{package}}) is. To update now, change that setting.',
      { settings, agent: product, package: dependency }
    )
  }
  return translate(
    'agentCliUpdate.npmReleaseTooNew',
    'Your npm config sets {{settings}}, which keeps npm from installing releases that are too new, and the latest {{agent}} release is. To update now, change that setting.',
    { settings, agent: product }
  )
}
