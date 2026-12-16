// What npm itself reported while an agent CLI updated: updaters run npm and often keep its error to themselves.

import { mkdir, open, readdir, realpath, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { isValidAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import { relativePathInsideRoot } from '../../shared/file-access/cross-platform-path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { resolveWindowsCommand } from '../windows/windows-command-paths'
import { npmAgeGateNote, readNpmAgeGate } from './agent-cli-npm-age-gate'

// A run's command is logged in its first lines and its errors in its last; a big install's log is mostly fetches between.
const LOG_HEAD_BYTES = 16 * 1024
const LOG_TAIL_BYTES = 256 * 1024
const SHOWN_LINES = 24
const SHOWN_LINE_CHARS = 400
// Asked only after a failed update in which npm ran and reported nothing, so only that failure view waits.
const NPM_ROOT_MS = 5_000
const DRY_RUN_MS = 15_000
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/

type NpmFailure = { command: string; errors: string[] }

/** Where one update's npm runs log and the environment that sends them there; empty until its updater starts. */
export type NpmRunLogs = { dir?: string; env?: Record<string, string> }

/** The updater's `env`, its npm (8.19 and later) logging to a folder kept until this agent's next manual update. */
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
    } else if (level === 'verbose' && message.startsWith('argv ')) {
      // Unlike npm's `title` line, this keeps `--global`, without which a copied command installs elsewhere.
      command = `npm ${message.slice('argv '.length).replace(/"([^"\s]+)"/g, '$1')}`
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

function runNpm(args: string[], env: Record<string, string>, timeoutMs: number) {
  return runProcess({
    // A bare name finds only npm.exe on Windows; installs ship npm.cmd.
    program: resolveWindowsCommand('npm', env),
    args,
    // Where the updater ran, so npm reads the same config.
    cwd: homedir(),
    env,
    timeoutMs,
    maxOutputBytes: 4096,
    terminationBarrier: true
  })
}

/** The package npm's own global install put at `realPath`; null for a copy bun, Homebrew or another npm owns. */
async function npmGlobalPackageAt(
  realPath: string,
  env: Record<string, string>
): Promise<string | null> {
  const asked = await runNpm(['root', '--global'], env, NPM_ROOT_MS)
  const root = asked.code === 0 ? asked.stdout.trim() : ''
  if (!root) {
    return null
  }
  const inside = relativePathInsideRoot(await realpath(root).catch(() => root), realPath)
  const [, name] = /^((?:@[^/]+\/)?[^/]+)\//.exec(inside?.replaceAll('\\', '/') ?? '') ?? []
  return name && NPM_PACKAGE.test(name) ? name : null
}

// npm changes nothing on a dry run; it only says whether it would install that exact release.
async function dryRunFailures(
  spec: string,
  env: Record<string, string>,
  dir: string
): Promise<NpmFailure[]> {
  const args = ['install', '--global', '--dry-run', '--no-audit', '--no-fund', spec]
  await runNpm(args, env, DRY_RUN_MS)
  return (await readNpmRuns(dir)).failures
}

const blockedByAge = (failure: NpmFailure): boolean =>
  failure.errors.some((line) => /^notarget .* with a date before /.test(line))

/** Why npm did not install the release: the age setting behind a refusal, then its errors the updater did not print. */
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
  // An age setting or a lagging mirror makes npm answer with an older release instead of an error.
  const silent = ran && failures.length === 0 && update.endedOnItsOwn
  if (silent && installed && latest && isValidAppVersion(latest)) {
    // Logged apart from the updater's own runs.
    const checkEnv = { ...env, npm_config_logs_dir: join(dir, 'check') }
    const pkg = await npmGlobalPackageAt(update.realPath, checkEnv)
    failures = pkg ? await dryRunFailures(`${pkg}@${latest}`, checkEnv, join(dir, 'check')) : []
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
