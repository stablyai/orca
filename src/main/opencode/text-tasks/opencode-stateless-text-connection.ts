import { lstat, mkdtemp, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir, userInfo } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import { killSourceControlAgentProcess } from '../../text-generation/execution/source-control-agent-termination'
import { spawnSourceControlAgent } from '../../text-generation/execution/source-control-agent-launch'
import { SOURCE_CONTROL_GENERATION_TIMEOUT_MS } from '../../text-generation/execution/source-control-generation-limits'
import { resolveOpenCodeDataDirectory } from '../accounts/opencode-data-directory'
import { probeOpenCodeCliVersion } from '../model-launch/opencode-cli-version'
import { openCodeSourceConfigDirectory } from '../opencode-instructions-config-dir'
import { runOwnedOpenCodeTextTask } from './opencode-owned-text-task'
import {
  openCodeStatelessAccountStore,
  storageUnavailable
} from './opencode-stateless-text-account'

const BASE_PROCESS_ENV = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'Path',
  'SystemRoot',
  'ComSpec'
]

function privateEnvironment(env: Record<string, string>, cwd: string) {
  return {
    ...Object.fromEntries(
      BASE_PROCESS_ENV.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]]))
    ),
    HOME: cwd,
    USERPROFILE: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    TMPDIR: cwd,
    TEMP: cwd,
    TMP: cwd,
    ...(process.platform === 'win32' ? { PROGRAMDATA: cwd } : {}),
    XDG_CACHE_HOME: cwd,
    XDG_CONFIG_HOME: cwd,
    XDG_DATA_HOME: cwd,
    XDG_STATE_HOME: cwd,
    OPENCODE_CONFIG_DIR: cwd,
    OPENCODE_CONFIG_PROJECT_DISABLE: 'true',
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_DISABLE_CLAUDE_CODE: 'true',
    OPENCODE_DISABLE_FFF: 'true',
    OPENCODE_FILEWATCHER_DISABLE: 'true',
    OPENCODE_TEST_HOME: cwd
  }
}

async function sourceDatabase(command: string, env: Record<string, string>, data: string) {
  if (env.OPENCODE_DB === ':memory:') {
    return null
  }
  if (env.OPENCODE_DB !== undefined) {
    return resolve(data, env.OPENCODE_DB)
  }
  // The CLI knows the release channel. Run its path-only command with disposable roots.
  const cwd = await mkdtemp(join(tmpdir(), 'orca-opencode-db-path-'))
  try {
    const result = await runProcess({
      program: command,
      args: ['debug', 'paths', 'db'],
      cwd,
      env: {
        ...privateEnvironment(env, cwd),
        OPENCODE_DISABLE_CHANNEL_DB: env.OPENCODE_DISABLE_CHANNEL_DB
      },
      timeoutMs: 5_000,
      maxOutputBytes: 4_096
    })
    const reported = result.stdout.trim()
    const name = basename(reported)
    if (
      result.code !== 0 ||
      result.timedOut ||
      result.outputTruncated ||
      !/^opencode(?:-[a-zA-Z0-9_-]+)?\.db$/.test(name) ||
      reported !== join(cwd, 'opencode', name)
    ) {
      throw new Error(storageUnavailable)
    }
    return join(data, name)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

async function pathAbsent(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT'
  }
}

async function verifyOpenCodeConfig(env: Record<string, string>): Promise<boolean> {
  const config = openCodeSourceConfigDirectory(env)
  let managedPaths: string[]
  if (process.platform === 'darwin') {
    managedPaths = [
      '/Library/Application Support/opencode',
      '/Library/Managed Preferences/ai.opencode.managed.plist',
      join('/Library/Managed Preferences', userInfo().username, 'ai.opencode.managed.plist')
    ]
  } else if (process.platform === 'win32') {
    managedPaths = [join(env.PROGRAMDATA || 'C:\\ProgramData', 'opencode')]
  } else {
    managedPaths = ['/etc/opencode']
  }
  return (
    isAbsolute(config) &&
    !isWslUncPath(config) &&
    (
      await Promise.all([
        ...managedPaths.map(pathAbsent),
        ...['opencode.json', 'opencode.jsonc', 'plugin', 'plugins'].map((name) =>
          pathAbsent(join(config, name))
        )
      ])
    ).every(Boolean)
  )
}

async function executableIdentity(command: string) {
  const { dev, ino, size, mtimeMs, ctimeMs } = await stat(command)
  return JSON.stringify([dev, ino, size, mtimeMs, ctimeMs])
}

export async function openCodeStatelessTextConnection(
  command: string,
  launchEnv: Record<string, string>,
  currentAccount: () => Promise<boolean>
) {
  const env = overlayEnvironmentVariables({}, launchEnv, process.platform)
  env.OPENCODE_DISABLE_AUTOUPDATE = 'true'
  const identity = await executableIdentity(command)
  const version = await probeOpenCodeCliVersion({
    executablePath: command,
    env,
    hostIdentity: identity
  })
  if (version.version !== '2.0.32' && version.version !== '2.3.2') {
    return {
      available: false,
      message: version.version
        ? `OpenCode ${version.version} has no verified isolated text mode. Orca has verified the stateless endpoints for OpenCode 2.0.32 and 2.3.2.`
        : 'Orca could not determine whether the installed OpenCode supports isolated text.'
    } as const
  }
  const home = env[process.platform === 'win32' ? 'USERPROFILE' : 'HOME'] || homedir()
  const data = resolveOpenCodeDataDirectory(env, home)
  const supportsSaved = version.version === '2.3.2'
  if (
    (!supportsSaved && env.OPENCODE_DB !== ':memory:') ||
    !isAbsolute(data) ||
    isWslUncPath(data) ||
    (env.XDG_DATA_HOME !== undefined && env.XDG_DATA_HOME !== env.XDG_DATA_HOME.trim()) ||
    !(await pathAbsent(join(data, 'auth.json'))) ||
    env.OPENCODE_AUTH_CONTENT
  ) {
    return {
      available: false,
      message: supportsSaved
        ? 'Isolated OpenCode text requires a local v2 account store without a legacy auth file or inline credentials.'
        : 'OpenCode 2.0.32 requires an environment-backed account with an in-memory database. Saved API keys require OpenCode 2.3.2.'
    } as const
  }
  if (
    [
      'OPENCODE_CONFIG',
      'OPENCODE_CONFIG_CONTENT',
      'OPENCODE_SIMULATE',
      'OPENCODE_TEST_HOME',
      'OPENCODE_MODELS_PATH',
      'OPENCODE_MODELS_URL',
      'OPENCODE_PTY_HANDOFF'
    ].some((name) => env[name] !== undefined) ||
    !(await verifyOpenCodeConfig(env))
  ) {
    return {
      available: false,
      message:
        'The selected OpenCode configuration cannot be isolated while retaining its provider routing. Isolated text requires a base configuration without config files or plugins.'
    } as const
  }
  let accounts: Awaited<ReturnType<typeof openCodeStatelessAccountStore>> | undefined
  try {
    if (supportsSaved) {
      const database = await sourceDatabase(command, env, data)
      if (
        database &&
        (isWslUncPath(database) || (process.platform === 'win32' && database.startsWith('\\\\')))
      ) {
        throw new Error(storageUnavailable)
      }
      accounts = await openCodeStatelessAccountStore(database)
      if (!accounts.hasConnection(env)) {
        return {
          available: false,
          message:
            'The selected OpenCode account has no connection for a verified isolated text provider.'
        } as const
      }
    }
  } catch {
    return { available: false, message: storageUnavailable } as const
  }
  return {
    available: true,
    identity: [command, identity, version.version, Object.entries(env).sort(), accounts?.identity],
    generate: async (model: string, prompt: string, parent?: AbortSignal, effort?: string) => {
      const signal = AbortSignal.any([
        AbortSignal.timeout(SOURCE_CONTROL_GENERATION_TIMEOUT_MS),
        ...(parent ? [parent] : [])
      ])
      signal.throwIfAborted()
      const cwd = await mkdtemp(join(tmpdir(), 'orca-opencode-stateless-'))
      try {
        const sourceCurrent = async () =>
          (await currentAccount()) &&
          (await executableIdentity(command)) === identity &&
          (await verifyOpenCodeConfig(env)) &&
          (await pathAbsent(join(data, 'auth.json')))
        const selection = await accounts?.bind(model, env, sourceCurrent)
        await selection?.binding.checkCurrent()
        return await runOwnedOpenCodeTextTask({
          binary: command,
          prefixArgs: [],
          cwd,
          env: supportsSaved
            ? {
                ...privateEnvironment(env, cwd),
                OPENCODE_DISABLE_MODELS_FETCH: 'true',
                OPENCODE_DB: ':memory:',
                ...selection?.environment
              }
            : { ...env, ...privateEnvironment(env, cwd) },
          prompt,
          runArgs: [],
          statelessModel: model,
          statelessEffort: effort,
          statelessBinding: selection?.binding,
          signal,
          spawn: spawnSourceControlAgent,
          stop: killSourceControlAgentProcess
        })
      } finally {
        await rm(cwd, { recursive: true, force: true })
      }
    }
  } as const
}
