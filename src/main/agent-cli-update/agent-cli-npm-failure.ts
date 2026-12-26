// What npm itself reported while an agent CLI updated: updaters run npm and often keep its error to themselves.

import { readdir, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { isValidAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import { relativePathInsideRoot } from '../../shared/file-access/cross-platform-path'
import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { resolveWindowsCommandAsync } from '../windows/windows-command-paths'
import { ageGateRefusals, npmAgeGateNote, readNpmAgeGate } from './agent-cli-npm-age-gate'
import {
  cleanupNpmRunLogs,
  probeNpmEnv,
  stripNpmTempLogPointers,
  stripTempLogPointerLines,
  watchNpmRuns,
  withTempProbeDir,
  type NpmRunLogs
} from './agent-cli-npm-logs'
import { isNpmInstall } from './agent-cli-update-agents'

export { cleanupNpmRunLogs, stripNpmTempLogPointers, watchNpmRuns, type NpmRunLogs }

const SHOWN_LINES = 24
const SHOWN_LINE_CHARS = 400
// Asked only after a failed update in which npm ran and reported nothing, so only that failure view waits.
const NPM_ROOT_MS = 5_000
const DRY_RUN_MS = 15_000
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/

type NpmFailure = { command: string; errors: string[] }

/** The command of one run in npm's debug log, and its error lines when it failed. */
function parseNpmDebugLog(text: string): NpmFailure {
  let command = 'npm'
  let exit: string | null = null
  const errors: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const [, level, message = ''] = /^\d+ ([a-z]+)(?: (.*))?$/.exec(line) ?? []
    if (level === 'error') {
      // A stack's frames say nothing to the user; Node prints the cause after them.
      if (!/^\s+(?:at \S|\.\.\. \d+ lines matching )/.test(message)) {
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

function parseNpmStderr(command: string, stderr: string): NpmFailure | null {
  const errors: string[] = []
  for (const rawLine of stripAnsiEscapeSequences(stderr).split(/\r?\n/)) {
    const match = /^npm (?:error|ERR!)(?: (.*))?$/.exec(rawLine)
    if (!match) {
      continue
    }
    const message = (match[1] ?? '').trimEnd()
    if (
      !/^\s+(?:at \S|\.\.\. \d+ lines matching )/.test(message) &&
      message !== 'Log files were not written due to the config logs-max=0'
    ) {
      errors.push(message)
    }
  }
  while (errors.at(-1) === '') {
    errors.pop()
  }
  return errors.length > 0 ? { command, errors } : null
}

/** Whether npm ran at all during the update, and each command of it that failed and did not later succeed. */
async function readNpmRuns(
  dir: string,
  ignoreNames?: ReadonlySet<string>
): Promise<{ ran: boolean; failures: NpmFailure[] }> {
  // npm names each log by its start time, so name order is run order.
  const names = (await readdir(dir).catch(() => []))
    .filter((name) => name.endsWith('.log') && !ignoreNames?.has(name))
    .sort()
  const failures = new Map<string, NpmFailure>()
  for (const name of names) {
    const run = parseNpmDebugLog(await readFile(join(dir, name), 'utf8').catch(() => ''))
    // An updater retries a command; its last run is what happened.
    failures.delete(run.command)
    if (run.errors.length > 0) {
      failures.set(run.command, run)
    }
  }
  return { ran: names.length > 0, failures: [...failures.values()] }
}

async function runNpm(
  args: string[],
  env: Record<string, string>,
  timeoutMs: number,
  options?: { maxOutputBytes?: number; outputCapture?: 'head' | 'tail' }
) {
  return runProcess(
    {
      // A bare name finds only npm.exe on Windows; installs ship npm.cmd.
      program: await resolveWindowsCommandAsync('npm', env),
      args,
      // Where the updater ran, so npm reads the same config.
      cwd: homedir(),
      env,
      timeoutMs,
      maxOutputBytes: options?.maxOutputBytes ?? 4096,
      terminationBarrier: true
    },
    options?.outputCapture
  )
}

/** The package npm's own global install put at `realPath`; null for a copy bun, Homebrew or another npm owns. */
async function npmGlobalPackageAt(
  realPath: string,
  env: Record<string, string>
): Promise<string | null> {
  const asked = await runNpm(['root', '--global'], env, NPM_ROOT_MS).catch(() => null)
  const root = asked?.code === 0 ? asked.stdout.trim() : ''
  if (!root) {
    return null
  }
  const inside = relativePathInsideRoot(await realpath(root).catch(() => root), realPath)
  const [, name] = /^((?:@[^/]+\/)?[^/]+)\//.exec(inside?.replaceAll('\\', '/') ?? '') ?? []
  return name && NPM_PACKAGE.test(name) ? name : null
}

function npmPackageFromPath(realPath: string): string | null {
  const normalized = realPath.replaceAll('\\', '/')
  let afterNodeModules: string | null = null
  for (const match of normalized.matchAll(/(?:^|\/)node_modules\//g)) {
    afterNodeModules = normalized.slice(match.index + match[0].length)
  }
  if (!afterNodeModules) {
    return null
  }
  const [, name] = /^((?:@[^/]+\/)?[^/]+)\//.exec(afterNodeModules) ?? []
  return name && NPM_PACKAGE.test(name) ? name : null
}

// npm changes nothing on a dry run; it only says whether it would install that exact release.
async function dryRunFailures(
  spec: string,
  env: Record<string, string>,
  logDir?: string
): Promise<NpmFailure[]> {
  // npm's default retries outlast the time limit, which would leave an unreachable registry unexplained.
  const args = ['install', '--global', '--dry-run', '--fetch-retries=0', spec]
  const asked = await runNpm(args, env, DRY_RUN_MS, {
    maxOutputBytes: 16_384,
    outputCapture: 'tail'
  }).catch(() => null)
  if (logDir) {
    const logged = (await readNpmRuns(logDir)).failures
    if (logged.length > 0) {
      const realLogDir = await realpath(logDir).catch(() => logDir)
      return logged
        .map((failure) => ({
          command: failure.command,
          errors: stripTempLogPointerLines(failure.errors, logDir, realLogDir)
        }))
        .filter((failure) => failure.errors.length > 0)
    }
  }
  if (!asked || asked.code === 0 || asked.timedOut) {
    return []
  }
  const parsed = parseNpmStderr(`npm ${args.join(' ')}`, asked.stderr)
  return parsed ? [parsed] : []
}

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
  const { dir, userDir, existingLogs, env } = update.npm
  if (!env) {
    return ''
  }
  let ran = false
  let failures: NpmFailure[] = []
  if (dir) {
    ;({ ran, failures } = await readNpmRuns(dir))
  } else if (userDir) {
    ;({ ran, failures } = await readNpmRuns(userDir, existingLogs))
  }

  let targetPkg: string | null | undefined
  // An age setting or a lagging mirror makes npm answer with an older release instead of an error.
  const canProbeWithoutLogs =
    !ran && isNpmInstall(update.realPath) && !/(?:^|\n)npm (?:error|ERR!) /.test(update.output)
  const shouldDryRun =
    (ran || canProbeWithoutLogs) &&
    failures.length === 0 &&
    update.endedOnItsOwn &&
    Boolean(installed && latest && isValidAppVersion(latest))

  const initialRefusals = shouldDryRun
    ? []
    : ageGateRefusals(failures, update.output, failures.length === 0 && !ran)

  let ageNote = ''
  if (shouldDryRun || initialRefusals.length > 0) {
    await withTempProbeDir(dir, async (probeDir) => {
      const quietProbeEnv = probeNpmEnv(env, probeDir, { disableLogs: true })
      if (shouldDryRun && latest) {
        targetPkg = await npmGlobalPackageAt(update.realPath, quietProbeEnv)
        if (targetPkg) {
          const checkDir = dir ? join(probeDir, 'check') : undefined
          const checkEnv = checkDir
            ? probeNpmEnv(env, checkDir, { stderrMode: true })
            : probeNpmEnv(env, probeDir, { disableLogs: true, stderrMode: true })
          failures = await dryRunFailures(`${targetPkg}@${latest}`, checkEnv, checkDir)
        }
      }
      const refusals = shouldDryRun ? ageGateRefusals(failures, '', false) : initialRefusals
      if (refusals.length === 0) {
        return
      }
      const [gate, resolvedPkg] = await Promise.all([
        readNpmAgeGate(quietProbeEnv, homedir()),
        targetPkg !== undefined ? targetPkg : npmGlobalPackageAt(update.realPath, quietProbeEnv)
      ])
      const pathPkg = resolvedPkg ? null : npmPackageFromPath(update.realPath)
      const isTargetRefusal = refusals.some(({ pkg, requested }) => {
        if (resolvedPkg) {
          return pkg === resolvedPkg
        }
        return requested.length > 0 ? requested.includes(pkg) : pkg === pathPkg
      })
      const dependency = isTargetRefusal ? undefined : refusals[0].pkg
      ageNote = npmAgeGateNote(update.agent, gate, dependency)
    })
  }

  const realDir = dir ? await realpath(dir).catch(() => dir) : ''
  const lines = failures
    .map((failure) => ({
      command: failure.command,
      errors: dir ? stripTempLogPointerLines(failure.errors, dir, realDir) : failure.errors
    }))
    .filter(
      (failure) =>
        failure.errors.length > 0 && !failure.errors.every((line) => update.output.includes(line))
    )
    .flatMap(({ command, errors }) => [command, ...errors.map((line) => `npm error ${line}`)])
    .map((line) => line.slice(0, SHOWN_LINE_CHARS).trimEnd())
  const shown = lines.length > SHOWN_LINES ? [...lines.slice(0, SHOWN_LINES), '…'] : lines
  return [ageNote, shown.join('\n')].filter(Boolean).join('\n\n')
}
