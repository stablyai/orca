import { createHash } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { gitExecFileAsyncBuffer } from '../command-runner/git-exec-file-buffer'
import {
  nonInteractiveGitEnv,
  offlineGitEnv
} from '../command-runner/git-environment/git-process-env'
import { isGitWorktreeMutationInFlight } from '../command-runner/git-worktree-mutation-state'
import { localGitObjectsDirectory } from '../objects/local-git-object-quarantine'
import {
  decodeGitBytes,
  directoryStamp,
  fileStamp,
  lstatIfPresent,
  MAX_GIT_OUTPUT,
  nulRecords,
  readRegularFile,
  refuse
} from './workspace-path-policy'

export const gitConfig = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'gc.auto=0',
  '-c',
  'maintenance.auto=false',
  '-c',
  'splitIndex.sharedIndexExpire=never'
]
export const gitTimeout = 30_000

export function captureEnv(): NodeJS.ProcessEnv {
  const {
    PATH,
    HOME,
    XDG_CONFIG_HOME,
    GIT_CONFIG_GLOBAL,
    GIT_CONFIG_SYSTEM,
    GIT_CONFIG_NOSYSTEM,
    GIT_ATTR_NOSYSTEM,
    GIT_CONFIG,
    GIT_CONFIG_COUNT,
    GIT_CONFIG_PARAMETERS,
    GIT_ATTR_SOURCE
  } = process.env
  if (
    GIT_CONFIG !== undefined ||
    GIT_CONFIG_PARAMETERS !== undefined ||
    GIT_ATTR_SOURCE !== undefined ||
    (GIT_CONFIG_COUNT !== undefined && GIT_CONFIG_COUNT !== '0') ||
    [GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM].some(
      (file) => file !== undefined && !path.isAbsolute(file)
    )
  ) {
    refuse('UNSUPPORTED_REPOSITORY')
  }
  return offlineGitEnv(
    nonInteractiveGitEnv({
      PATH,
      HOME,
      XDG_CONFIG_HOME,
      GIT_CONFIG_GLOBAL,
      GIT_CONFIG_SYSTEM,
      GIT_CONFIG_NOSYSTEM,
      GIT_ATTR_NOSYSTEM,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_TERMINAL_PROMPT: '0'
    })
  )
}

function sourceReader(cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const options = { cwd, env, signal, timeout: gitTimeout, maxBuffer: MAX_GIT_OUTPUT }
  return {
    async bytes(args: string[], stdin?: string): Promise<Buffer> {
      signal?.throwIfAborted()
      return (await gitExecFileAsyncBuffer([...gitConfig, ...args], { ...options, stdin })).stdout
    },
    async checkedBytes(args: string[], stdin?: string): Promise<Buffer> {
      signal?.throwIfAborted()
      const command = [...gitConfig, ...args]
      const { stdout, stderr } = await gitExecFileAsync(command, { ...options, stdin })
      if (stderr) {
        refuse('CAPTURE_FAILED')
      }
      const raw = (await gitExecFileAsyncBuffer(command, { ...options, stdin })).stdout
      if (!raw.equals(Buffer.from(stdout))) {
        refuse('SOURCE_CHANGED')
      }
      return raw
    }
  }
}

export function gitLine(stdout: Buffer | string): string {
  const value = (typeof stdout === 'string' ? stdout : decodeGitBytes(stdout)).slice(0, -1)
  if (
    !stdout.length ||
    stdout.at(-1) !== (typeof stdout === 'string' ? '\n' : 10) ||
    !value ||
    /\p{Cc}/u.test(value)
  ) {
    refuse('CAPTURE_FAILED')
  }
  return value
}

export function oidLine(stdout: Buffer | string): string {
  const oid = gitLine(stdout)
  if (!/^[a-f0-9]{40}$/.test(oid)) {
    refuse('UNSUPPORTED_REPOSITORY')
  }
  return oid
}

export function isPathInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function requireAbsent(
  paths: string[],
  code: 'UNSUPPORTED_REPOSITORY' | 'SOURCE_BUSY_OR_UNKNOWN'
) {
  for (const file of paths) {
    if (await lstatIfPresent(file)) {
      refuse(code)
    }
  }
}

function checkConfig(config: Buffer): void {
  for (const record of nulRecords(config)) {
    const [key, value = 'true'] = decodeGitBytes(record).split(/\n(.*)/s, 2)
    if (!key) {
      refuse('UNSUPPORTED_REPOSITORY')
    }
    const lower = value.toLowerCase()
    const enabled = !/^(?:false|no|off|0)?$/.test(lower)
    if (
      (key === 'core.filemode' && !/^(?:true|yes|on|1)$/.test(lower)) ||
      ([
        'core.autocrlf',
        'core.sparsecheckout',
        'core.splitindex',
        'index.sparse',
        'core.ignorestat'
      ].includes(key) &&
        enabled) ||
      (key === 'core.eol' && lower !== 'native') ||
      key === 'diff.external' ||
      /^remote\..*\.(?:promisor|partialclonefilter)$/.test(key) ||
      (key.startsWith('extensions.') &&
        key !== 'extensions.worktreeconfig' &&
        !(key === 'extensions.objectformat' && lower === 'sha1'))
    ) {
      refuse('UNSUPPORTED_REPOSITORY')
    }
  }
}

async function ignoreAndAttributeStamps(
  root: string,
  commonDir: string,
  env: NodeJS.ProcessEnv,
  config: Buffer
) {
  const files = [
    path.join(commonDir, 'info', 'exclude'),
    path.join(commonDir, 'info', 'attributes')
  ]
  const configHome = env.XDG_CONFIG_HOME || (env.HOME && path.join(env.HOME, '.config'))
  if (configHome) {
    files.push(
      path.resolve(root, configHome, 'git', 'ignore'),
      path.resolve(root, configHome, 'git', 'attributes')
    )
  }
  for (const record of nulRecords(config)) {
    const [key, value] = decodeGitBytes(record).split(/\n(.*)/s, 2)
    if (key !== 'core.excludesfile' && key !== 'core.attributesfile') {
      continue
    }
    if (value === undefined || /^(?:~(?!\/)|%\()/.test(value) || value.includes('\0')) {
      refuse('UNSUPPORTED_REPOSITORY')
    }
    if (value.startsWith('~/') && !env.HOME) {
      refuse('UNSUPPORTED_REPOSITORY')
    }
    if (value) {
      files.push(
        path.resolve(root, value.startsWith('~/') ? path.join(env.HOME!, value.slice(2)) : value)
      )
    }
  }
  const stamps: (string | null)[] = []
  for (const file of new Set(files)) {
    const info = await lstatIfPresent(file)
    if (info && !info.isFile()) {
      refuse('UNSUPPORTED_REPOSITORY')
    }
    stamps.push(info ? fileStamp(info) : null)
  }
  return stamps
}

export async function inspectSource(root: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  if (await isGitWorktreeMutationInFlight(root, {})) {
    refuse('SOURCE_BUSY_OR_UNKNOWN')
  }
  const read = sourceReader(root, env, signal).bytes
  if (
    gitLine(await read(['rev-parse', '--show-toplevel'])) !== root ||
    gitLine(await read(['rev-parse', '--is-inside-work-tree'])) !== 'true' ||
    gitLine(await read(['rev-parse', '--is-shallow-repository'])) !== 'false'
  ) {
    refuse('UNSUPPORTED_REPOSITORY')
  }
  const gitDir = gitLine(await read(['rev-parse', '--absolute-git-dir']))
  const commonDir = path.resolve(root, gitLine(await read(['rev-parse', '--git-common-dir'])))
  const indexPath = path.resolve(root, gitLine(await read(['rev-parse', '--git-path', 'index'])))
  const metadata = await lstatIfPresent(path.join(root, '.git'))
  if (
    !metadata ||
    indexPath !== path.join(gitDir, 'index') ||
    (gitDir === commonDir
      ? gitDir !== path.join(root, '.git') || !metadata.isDirectory()
      : path.dirname(gitDir) !== path.join(commonDir, 'worktrees') ||
        !metadata.isFile() ||
        metadata.nlink !== 1n)
  ) {
    refuse('UNSUPPORTED_REPOSITORY')
  }
  const device = (await lstat(root, { bigint: true })).dev
  const { hostPath, gitPath } = await localGitObjectsDirectory(commonDir, undefined, signal)
  if (hostPath !== gitPath || hostPath !== path.join(commonDir, 'objects')) {
    refuse('UNSUPPORTED_REPOSITORY')
  }
  const objectInfo = path.join(hostPath, 'info')
  const packDir = path.join(hostPath, 'pack')
  const stamps: string[] = []
  for (const dir of [root, gitDir, commonDir, hostPath, objectInfo, packDir]) {
    stamps.push(await directoryStamp(dir, device))
  }
  await requireAbsent(
    [
      path.join(objectInfo, 'alternates'),
      path.join(objectInfo, 'http-alternates'),
      path.join(commonDir, 'info', 'grafts'),
      path.join(commonDir, 'shallow')
    ],
    'UNSUPPORTED_REPOSITORY'
  )
  if ((await readdir(packDir)).some((name) => name.endsWith('.promisor'))) {
    refuse('UNSUPPORTED_REPOSITORY')
  }

  const reader = sourceReader(
    root,
    {
      ...env,
      GIT_DIR: gitDir,
      GIT_COMMON_DIR: commonDir,
      GIT_WORK_TREE: root,
      GIT_INDEX_FILE: indexPath,
      GIT_OBJECT_DIRECTORY: hostPath
    },
    signal
  )
  const originalRef = gitLine(await reader.bytes(['symbolic-ref', '--no-recurse', 'HEAD']))
  if (
    !originalRef.startsWith('refs/heads/') ||
    originalRef.includes('..') ||
    originalRef.includes('@{') ||
    originalRef.split('').some((character) => ' ~^:?*[]\\'.includes(character)) ||
    originalRef
      .split('/')
      .some((part) => !part || part.startsWith('.') || part.endsWith('.lock')) ||
    originalRef.endsWith('.')
  ) {
    refuse('UNSUPPORTED_REPOSITORY')
  }
  await requireAbsent(
    [
      ...[
        'index.lock',
        'HEAD.lock',
        'MERGE_HEAD',
        'MERGE_AUTOSTASH',
        'CHERRY_PICK_HEAD',
        'REVERT_HEAD',
        'REBASE_HEAD',
        'AUTO_MERGE',
        'rebase-merge',
        'rebase-apply',
        'sequencer',
        'BISECT_START'
      ].map((name) => path.join(gitDir, name)),
      ...['packed-refs.lock', 'config.lock', `${originalRef}.lock`].map((name) =>
        path.join(commonDir, name)
      )
    ],
    'SOURCE_BUSY_OR_UNKNOWN'
  )
  if (
    (await reader.bytes(['for-each-ref', '--count=1', '--format=%(objectname)', 'refs/replace/']))
      .length
  ) {
    refuse('UNSUPPORTED_REPOSITORY')
  }
  const headOid = oidLine(await reader.bytes(['rev-parse', '--verify', 'HEAD^{commit}']))
  if (oidLine(await reader.bytes(['rev-parse', '--verify', 'HEAD'])) !== headOid) {
    refuse('UNSUPPORTED_REPOSITORY')
  }
  const config = await reader.checkedBytes(['config', '--null', '--list', '--includes'])
  checkConfig(config)
  const rules = await ignoreAndAttributeStamps(root, commonDir, env, config)
  const indexInfo = await lstat(indexPath, { bigint: true })
  if (indexInfo.dev !== device) {
    refuse('UNSUPPORTED_REPOSITORY')
  }
  const index = await readRegularFile(indexPath, indexInfo, MAX_GIT_OUTPUT)
  const state = (metadataStamp: string) =>
    createHash('sha256')
      .update(config)
      .update(
        JSON.stringify([
          root,
          gitDir,
          commonDir,
          hostPath,
          originalRef,
          headOid,
          stamps,
          rules,
          metadataStamp,
          fileStamp(indexInfo)
        ])
      )
      .update(index)
      .digest('hex')
  return {
    gitDir,
    commonDir,
    objectPath: gitPath,
    headOid,
    originalRef,
    index,
    state: state(fileStamp(metadata)),
    // Git may create the first worktrees directory during a verified import.
    materializationState: state(metadata.isDirectory() ? stamps[1]! : fileStamp(metadata)),
    reader
  }
}
