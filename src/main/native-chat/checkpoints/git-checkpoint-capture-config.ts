import { stat } from 'node:fs/promises'
import path from 'node:path'
import {
  runCheckpointGit,
  type CheckpointGitResult,
  type CheckpointGitTarget
} from './git-checkpoint-env'

export async function readCaptureConfig(target: CheckpointGitTarget): Promise<CheckpointGitResult> {
  return runCheckpointGit(
    target,
    [
      'config',
      '--null',
      '--get-regexp',
      '^(core\\.(sparsecheckout|autocrlf|eol|filemode|symlinks|ignorecase|precomposeunicode|checkstat|trustctime|ignorestat|attributesfile|checkroundtripencoding)|filter\\..*)$'
    ],
    { allowNonZeroExit: true }
  )
}

export function lastGitConfigValue(stdout: string, key: string): string | null | undefined {
  let value: string | null | undefined
  for (const record of stdout.split('\0')) {
    const newline = record.indexOf('\n')
    if ((newline === -1 ? record : record.slice(0, newline)) === key) {
      value = newline === -1 ? null : record.slice(newline + 1)
    }
  }
  return value
}

export function parseGitBool(value: string | null): boolean {
  if (value === null || /^(?:true|yes|on)$/i.test(value)) {
    return true
  }
  const integer = /^\s*[+-]?(?:0x([\da-f]+)|([1-9]\d*|0[0-7]*))[kmg]?$/i.exec(value)
  return integer !== null && /[1-9a-f]/i.test(integer[1] ?? integer[2]!)
}

/** True when Git's `core.autocrlf` converts line endings (`input` or any Git-truthy value like `true`/`yes`/`on`/`1`). */
export function isGitAutocrlfActive(value: string | null | undefined): boolean {
  if (value === undefined) {
    return false
  }
  if (value === null) {
    return true
  }
  const trimmed = value.trim()
  return /^input$/i.test(trimmed) || parseGitBool(trimmed)
}

async function statSignature(file: string): Promise<string> {
  try {
    const info = await stat(file)
    return `${info.mtimeMs}:${info.size}:${info.ino}`
  } catch {
    return '-'
  }
}

export async function captureIndexFingerprint(input: {
  target: CheckpointGitTarget
  config: string
  gitCommonDir: string
  topLevel: string
  prefix: string
}): Promise<string> {
  const home = process.env.HOME
  const xdgConfigHome = process.env.XDG_CONFIG_HOME
  const globalAttributes =
    lastGitConfigValue(input.config, 'core.attributesfile') === undefined
      ? xdgConfigHome
        ? path.join(xdgConfigHome, 'git', 'attributes')
        : home
          ? path.join(home, '.config', 'git', 'attributes')
          : ''
      : (
          await runCheckpointGit(
            input.target,
            ['config', '--type=path', '--get', 'core.attributesFile'],
            { allowNonZeroExit: true }
          )
        ).stdout.replace(/\r?\n$/, '')
  const parents = ['']
  for (let end = input.prefix.indexOf('/'); end !== -1; end = input.prefix.indexOf('/', end + 1)) {
    if (end + 1 < input.prefix.length) {
      parents.push(input.prefix.slice(0, end + 1))
    }
  }
  const files = [
    path.join(input.gitCommonDir, 'info', 'attributes'),
    globalAttributes === '' ? '' : path.resolve(input.topLevel, globalAttributes),
    ...parents.map((parent) => path.join(input.topLevel, parent, '.gitattributes'))
  ]
  const signatures = await Promise.all(
    files.map((file) => (file === '' ? Promise.resolve('-') : statSignature(file)))
  )
  return `${input.config}\0${signatures.join('\0')}`
}

/** Find embedded repositories with an unborn HEAD so `git add -A` can exclude them cleanly. */
export async function listUnbornNestedRepoExclusions(
  target: CheckpointGitTarget,
  longPaths: readonly string[],
  env: NodeJS.ProcessEnv,
  maxBuffer: number,
  maxCandidates: number
): Promise<string[]> {
  const untracked = await runCheckpointGit(
    target,
    [...longPaths, 'ls-files', '--others', '--exclude-standard', '-z', '--', '.'],
    { env, maxBuffer }
  )
  const candidates = untracked.stdout.split('\0').filter((entry) => entry.endsWith('/'))
  if (candidates.length > maxCandidates) {
    return []
  }
  const exclusions: string[] = []
  for (const entry of candidates) {
    const nestedCwd = path.join(target.cwd, entry)
    try {
      await stat(path.join(nestedCwd, '.git'))
      const head = await runCheckpointGit(
        { cwd: nestedCwd, signal: target.signal },
        ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
        { allowNonZeroExit: true }
      )
      if (head.exitCode !== 0 || !/^[0-9a-f]{40,64}$/.test(head.stdout.trim())) {
        exclusions.push(`:(exclude,literal)${entry}`)
      }
    } catch {
      // Not an embedded repo.
    }
  }
  return exclusions
}
