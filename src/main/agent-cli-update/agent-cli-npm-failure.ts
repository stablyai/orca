// What npm itself reported while an agent CLI updated: updaters run npm and often keep its error to themselves.

import { mkdir, open, readdir, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { isValidAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { resolveWindowsCommand } from '../windows/windows-command-paths'
import { npmAgeGateNote, readNpmAgeGate } from './agent-cli-npm-age-gate'

// A run's command is logged in its first lines and its errors in its last; a big install's log is mostly fetches between.
const LOG_HEAD_BYTES = 16 * 1024
const LOG_TAIL_BYTES = 256 * 1024
const SHOWN_LINES = 24
const SHOWN_LINE_CHARS = 400
// Runs only after a failed update in which npm ran and reported nothing, so a slow npm delays that failure view by at most this.
const DRY_RUN_MS = 15_000
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/

type NpmFailure = { command: string; errors: string[] }

/** Where one update's npm runs log and the environment that sends them there; empty until its updater starts. */
export type NpmRunLogs = { dir?: string; env?: Record<string, string> }

/**
 * The updater's `env`, with the npm (8.19 and later) it runs logging to an empty folder of this
 * agent's. The folder is kept until the agent's next manual update runs, so the log npm points at
 * stays readable. With no `logs` to fill, or no folder, npm logs where it did.
 */
export async function watchNpmRuns(
  logs: NpmRunLogs | null,
  agent: AgentCliUpdateAgent,
  env: Record<string, string>
): Promise<Record<string, string>> {
  if (!logs) {
    return env
  }
  try {
    const dir = join(getProfileUserDataPath(), 'agent-cli-update-npm-logs', agent)
    await rm(dir, { recursive: true, force: true })
    await mkdir(dir, { recursive: true })
    // npm reads the variable in any case, so a copy the user set in another case would compete.
    const rest = Object.entries(env).filter(([key]) => !/^npm_config_logs[-_]dir$/i.test(key))
    logs.dir = dir
    logs.env = { ...Object.fromEntries(rest), npm_config_logs_dir: dir }
    return logs.env
  } catch {
    return env
  }
}

/** The command of one run in npm's debug log, and its error lines when it failed. */
function parseNpmDebugLog(text: string): NpmFailure {
  let command = 'npm'
  let exit: string | null = null
  const errors: string[] = []
  // npm logs a thrown error with its stack and fields under the entry's number; its first lines say what failed.
  let stackEntry: string | undefined
  for (const line of text.split(/\r?\n/)) {
    const [, entry, level, message = ''] = /^(\d+) ([a-z]+)(?: (.*))?$/.exec(line) ?? []
    if (level === 'error') {
      if (/^\s+at \S/.test(message)) {
        stackEntry = entry
      }
      if (entry !== stackEntry) {
        errors.push(message.trimEnd())
      }
    } else if (level === 'verbose' && message.startsWith('title ')) {
      command = message.slice('title '.length)
    } else if (level === 'verbose' && message.startsWith('exit ')) {
      exit = message.slice('exit '.length).trim()
    }
  }
  while (errors.at(-1) === '') {
    errors.pop()
  }
  // Listing what is installed can fail over a global tree's old problems, which never stop an update.
  const failed = exit !== '0' && !/^npm (?:ls|list|ll|la)\b/.test(command)
  return { command, errors: failed ? errors : [] }
}

async function readLog(path: string): Promise<string> {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    if (size <= LOG_HEAD_BYTES + LOG_TAIL_BYTES) {
      return await file.readFile('utf8')
    }
    const head = Buffer.alloc(LOG_HEAD_BYTES)
    const tail = Buffer.alloc(LOG_TAIL_BYTES)
    await file.read(head, 0, LOG_HEAD_BYTES, 0)
    await file.read(tail, 0, LOG_TAIL_BYTES, size - LOG_TAIL_BYTES)
    return `${head.toString('utf8')}\n${tail.toString('utf8')}`
  } finally {
    await file.close()
  }
}

/** Whether npm ran at all during the update, and each command of it that failed and did not later succeed. */
async function readNpmRuns(dir: string): Promise<{ ran: boolean; failures: NpmFailure[] }> {
  // npm names each log by its start time, so name order is run order.
  const names = (await readdir(dir).catch(() => [])).filter((name) => name.endsWith('.log')).sort()
  const failures = new Map<string, NpmFailure>()
  for (const name of names) {
    const run = parseNpmDebugLog(await readLog(join(dir, name)).catch(() => ''))
    // An updater retries a command; its last run is what happened.
    failures.delete(run.command)
    if (run.errors.length > 0) {
      failures.set(run.command, run)
    }
  }
  return { ran: names.length > 0, failures: [...failures.values()] }
}

/** The package a global npm install put at `realPath`: its folder directly under node_modules. */
function npmPackageAt(realPath: string): string | null {
  const [, name] =
    /\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(realPath.replaceAll('\\', '/')) ?? []
  return name && NPM_PACKAGE.test(name) ? name : null
}

// npm changes nothing on a dry run; it only says whether it would install that exact release.
async function dryRunFailures(
  spec: string,
  env: Record<string, string>,
  logsDir: string
): Promise<NpmFailure[]> {
  const args = ['install', '--global', '--dry-run', '--no-audit', '--no-fund', spec]
  // Logged apart from the updater's runs, so what Orca asked is shown as such.
  const dir = join(logsDir, 'check')
  await runProcess({
    // A bare name finds only npm.exe on Windows; installs ship npm.cmd.
    program: resolveWindowsCommand('npm', env),
    args,
    // Where the updater ran, so npm reads the same config.
    cwd: homedir(),
    env: { ...env, npm_config_logs_dir: dir },
    timeoutMs: DRY_RUN_MS,
    maxOutputBytes: 1024,
    terminationBarrier: true
  }).catch(() => undefined)
  const { failures } = await readNpmRuns(dir)
  // A dry run reads the global folder where an install would create it, so an error over a local
  // path is the check's own; what the registry answered is the reason.
  return failures
    .filter(({ errors }) => !errors.some((line) => line.startsWith('path ')))
    .map(({ errors }) => ({ command: ['npm', ...args].join(' '), errors }))
}

const blockedByAge = (failure: NpmFailure): boolean =>
  failure.errors.some((line) => /^notarget .* with a date before /.test(line))

/**
 * Why npm did not install the release, for the top of the failure view: the age setting behind a
 * refusal, then npm's own errors that the updater did not print. Empty when npm had no part in it.
 */
export async function npmFailureReason(update: {
  agent: AgentCliUpdateAgent
  npm: NpmRunLogs
  realPath: string
  /** The failure view's text so far. */
  output: string
  /** Read after the update, and behind `latest` when both are known. */
  installed: string | null
  latest: string | null
  /** False when Orca stopped the updater, which is then the reason. */
  endedOnItsOwn: boolean
}): Promise<string> {
  const { installed, latest } = update
  const { dir, env } = update.npm
  if (!dir || !env) {
    return ''
  }
  let { ran, failures } = await readNpmRuns(dir)
  // npm can leave a release out without an error: an age setting or a mirror that lags makes it
  // answer with an older one, and the updater then reports that it is current or installs that.
  const pkg = ran && failures.length === 0 ? npmPackageAt(update.realPath) : null
  if (pkg && update.endedOnItsOwn && installed && latest && isValidAppVersion(latest)) {
    failures = await dryRunFailures(`${pkg}@${latest}`, env, dir)
  }
  const ageNote = failures.some(blockedByAge)
    ? npmAgeGateNote(update.agent, await readNpmAgeGate(env, homedir()))
    : ''
  const lines = failures
    .filter((failure) => !failure.errors.every((line) => update.output.includes(line)))
    .flatMap(({ command, errors }) => [command, ...errors.map((line) => `npm error ${line}`)])
    .map((line) => line.slice(0, SHOWN_LINE_CHARS).trimEnd())
  const shown = lines.length > SHOWN_LINES ? [...lines.slice(0, SHOWN_LINES), '…'] : lines
  return [ageNote, shown.join('\n')].filter(Boolean).join('\n\n')
}
