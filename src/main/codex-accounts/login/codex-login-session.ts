import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { deleteEnvKeys } from '#shared/runtime/install-sibling-require'
import { redactProviderTokens } from '#shared/observability/redactor'
import {
  SHELL_NETWORK_ENVIRONMENT_KEYS,
  withSignInNetwork
} from '../../shell-environment/sign-in-network-environment'
import { withSignInReason, loginFailureReason } from '../../telemetry/sign-in-failure'
import { join } from 'node:path'
import { buildWindowsHostInteractiveLoginSpawn } from '../../providers/shell-launch/windows/windows-interactive-login-spawn'
import { withCliRuntimeOnPath } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '#shared/agent-accounts/codex/codex-auth-errors'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { isWindowsOnlyAgentCommand } from '../../codex-cli/windows-only-agent-cli'
import { resolveCodexCommandAsync } from '../../codex-cli/command'
import { CODEX_FILE_AUTH_STORE_ARGS } from '../../codex-cli/codex-read-only-app-server-args'
import { codexLoginSpawnError } from './codex-login-spawn-error'
import { getSpawnArgsForWindows } from '#shared/shell/launch/windows-batch-spawn'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { parseCodexLoginAuthUrl } from './codex-login-auth-url'
import { DEVICE_AUTH_TIMEOUT_MS, parseCodexDeviceAuthPrompt } from './codex-device-auth-prompt'
import { hasOAuthDenialText } from '../../telemetry/account-sign-in-telemetry'
import {
  buildConfiguredProxyEnv,
  SYSTEM_PROXY_LOOPBACK_BYPASS,
  type NetworkProxySettings
} from '#shared/network/network-proxy'
import { HostCopyError } from '#shared/host-copy/host-copy-error'
import {
  loginAuthChanged,
  readLoginAuthSnapshot,
  resolveCodexLoginCloseError
} from './codex-login-auth-snapshot'
import {
  buildWslCodexAvailabilityScript,
  buildWslCodexLoginArgs,
  WSL_CODEX_AVAILABILITY_TIMEOUT_MS
} from '../../codex-cli/wsl-codex-command'
import type {
  CodexLoginChild,
  CodexLoginSessionDependencies,
  LoginCancellation
} from './codex-login-types'

export type { CodexLoginChild }

// Allow copied-link sign-ins to finish across browsers and password managers.
const LOGIN_TIMEOUT_MS = 180_000
const CODEX_NETWORK_KEYS = [...SHELL_NETWORK_ENVIRONMENT_KEYS, 'CODEX_CA_CERTIFICATE']
const MAX_LOGIN_OUTPUT_CHARS = 4_000
const WINDOWS_LOGIN_AUTH_POLL_INTERVAL_MS = 500
const WINDOWS_LOGIN_POST_AUTH_EXIT_GRACE_MS = 5_000

export function buildCodexLoginProxyEnv(settings: NetworkProxySettings): Record<string, string> {
  const env = buildConfiguredProxyEnv(settings)
  // Codex cannot complete sign-in through SOCKS proxies.
  if (!/^https?:/.test(env.HTTPS_PROXY ?? '')) {
    return {}
  }
  const bypass = [env.NO_PROXY, ...SYSTEM_PROXY_LOOPBACK_BYPASS].filter(Boolean).join(',')
  return { ...env, NO_PROXY: bypass, no_proxy: bypass }
}

export async function runCodexLoginSession(
  managedHomePath: string,
  dependencies: CodexLoginSessionDependencies
): Promise<void> {
  let cancelSpawnedLogin: (() => boolean) | null = null
  let cancelled = false
  dependencies.setCancel(() => {
    // Latch only accepted cancellation so a refused attempt cannot disable later cancellation.
    if (cancelled || cancelSpawnedLogin?.() === false) {
      return false
    }
    // Remember pre-spawn cancellation so it prevents the browser from opening.
    cancelled = true
    return true
  })
  await runCodexLoginProcess(managedHomePath, dependencies, {
    isCancelled: () => cancelled,
    setSpawnedCancel: (cancel) => {
      cancelSpawnedLogin = cancel
    }
  })
}

async function runCodexLoginProcess(
  managedHomePath: string,
  dependencies: CodexLoginSessionDependencies,
  cancellation: LoginCancellation
): Promise<void> {
  const wslInfo = parseWslUncPath(managedHomePath)
  const deviceAuth = dependencies.deviceAuth ?? null
  const loginTimeoutMs = deviceAuth ? DEVICE_AUTH_TIMEOUT_MS : LOGIN_TIMEOUT_MS
  let hostCodexCommand: string | null = null
  let networkKeys = CODEX_NETWORK_KEYS
  let chatBase: Record<string, string> | null = null
  if (wslInfo) {
    await assertWslCodexCliAvailable(wslInfo)
  } else {
    const controller = new AbortController()
    cancellation.setSpawnedCancel(() => {
      controller.abort(new Error(CODEX_LOGIN_CANCELLED_MESSAGE))
      return true
    })
    const base = dependencies.resolveBaseEnvironment?.().catch(() => null)
    ;[hostCodexCommand, chatBase] = await waitForPromiseWithSignal(
      Promise.all([resolveCodexCommandAsync(), base ?? null]),
      controller.signal
    )
    if (
      (hostCodexCommand === 'codex' || isWindowsOnlyAgentCommand(hostCodexCommand)) &&
      dependencies.resolveBaseEnvironment
    ) {
      const { recoverAccountCommand, startFindsAccountCommand } =
        await import('../../providers/accounts/account-cli-command')
      const recovered = await waitForPromiseWithSignal(
        recoverAccountCommand(
          'codex',
          chatBase,
          dependencies.resolveBaseEnvironment,
          dependencies.configuredCommand,
          controller.signal
        ),
        controller.signal
      )
      if (recovered) {
        hostCodexCommand = recovered.command
        chatBase = recovered.env
        networkKeys = [...CODEX_NETWORK_KEYS, 'PATH']
      } else if (
        !(await waitForPromiseWithSignal(
          startFindsAccountCommand('codex', hostCodexCommand, controller.signal),
          controller.signal
        ))
      ) {
        throw codexLoginSpawnError(hostCodexCommand)
      }
    }
  }
  // Reauthentication requires changed credential bytes; avoid pre-spawn UNC reads for WSL.
  const authJsonPath = join(managedHomePath, 'auth.json')
  const initialAuthSnapshot = wslInfo ? null : readLoginAuthSnapshot(authJsonPath)
  const authenticated = () =>
    !wslInfo && loginAuthChanged(initialAuthSnapshot, readLoginAuthSnapshot(authJsonPath))
  if (cancellation.isCancelled()) {
    throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
  }

  const network = chatBase ? withSignInNetwork({}, chatBase, process.platform, networkKeys) : {}
  const hostEnv = { ...network, ...dependencies.proxyEnv, CODEX_HOME: managedHomePath }
  const envToDelete = chatBase
    ? CODEX_NETWORK_KEYS.filter((key) => !Object.hasOwn(hostEnv, key))
    : []
  if (dependencies.copyLink && !deviceAuth) {
    const { copyCodexLoginLink } = await import('./codex-copy-login')
    if (cancellation.isCancelled()) {
      throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
    }
    return copyCodexLoginLink({
      command: wslInfo ? dependencies.wslCommand : (hostCodexCommand ?? 'codex'),
      hostEnv,
      envToDelete,
      wsl: wslInfo,
      timeoutMs: loginTimeoutMs,
      cancellation,
      authenticated,
      onAuthUrl: dependencies.onAuthUrl
    })
  }

  // Stock WSL distros may lack a browser opener.
  const openAuthUrl = wslInfo ? (dependencies.openWslAuthUrl ?? null) : null

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const spawnConfig = wslInfo
      ? {
          command: dependencies.wslCommand,
          args: buildWslCodexLoginArgs(wslInfo.distro, wslInfo.linuxPath, {
            orcaOpensSignInLink: openAuthUrl !== null
          }),
          env: process.env,
          codexCommand: 'codex',
          interactiveLogin: null
        }
      : createHostLoginSpawn(hostEnv, envToDelete, deviceAuth !== null, hostCodexCommand ?? 'codex')
    const child = dependencies.spawn({
      command: spawnConfig.command,
      args: spawnConfig.args,
      env: spawnConfig.env,
      stdio: spawnConfig.interactiveLogin
        ? spawnConfig.interactiveLogin.stdio
        : ['ignore', 'pipe', 'pipe']
    })

    let settled = false
    let output = ''
    const appendOutput = (chunk: Buffer): void => {
      output = `${output}${chunk.toString()}`
      if (output.length > MAX_LOGIN_OUTPUT_CHARS) {
        output = output.slice(-MAX_LOGIN_OUTPUT_CHARS)
      }
    }

    // Browser link is on stderr, device-auth on stdout; per-stream buffers stop interleaving splits.
    let publishedAuthUrl = false
    const readLoginStream = (): ((chunk: Buffer) => void) => {
      let text = ''
      return (chunk) => {
        appendOutput(chunk)
        if (publishedAuthUrl) {
          return
        }
        text = `${text}${chunk.toString()}`.slice(-MAX_LOGIN_OUTPUT_CHARS)
        if (deviceAuth) {
          const prompt = parseCodexDeviceAuthPrompt(text)
          if (prompt) {
            publishedAuthUrl = true
            deviceAuth.onPrompt(prompt)
          }
          return
        }
        const authUrl = parseCodexLoginAuthUrl(text)
        if (authUrl) {
          publishedAuthUrl = true
          dependencies.onAuthUrl(authUrl)
          openAuthUrl?.(authUrl)
        }
      }
    }
    const [readStdout, readStderr] = [readLoginStream(), readLoginStream()]

    let timeout: ReturnType<typeof setTimeout> | null = null
    let authWatchInterval: ReturnType<typeof setInterval> | null = null
    let postAuthExitTimeout: ReturnType<typeof setTimeout> | null = null
    let postAuthKillStarted = false
    let pendingPostAuthKill: Promise<void> | null = null
    const detachTimersAndListeners = (): void => {
      if (timeout) {
        clearTimeout(timeout)
        timeout = null
      }
      if (authWatchInterval) {
        clearInterval(authWatchInterval)
        authWatchInterval = null
      }
      if (postAuthExitTimeout) {
        clearTimeout(postAuthExitTimeout)
        postAuthExitTimeout = null
      }
      child.stdout?.off('data', readStdout)
      child.stderr?.off('data', readStderr)
      child.off('close', onClose)
    }

    const invokeKillProcessTree = (): Promise<void> => {
      try {
        return Promise.resolve(
          dependencies.killProcessTree(child, spawnConfig.interactiveLogin)
        ).catch(() => {})
      } catch {
        return Promise.resolve()
      }
    }

    const settle = (callback: () => void, kill = false): void => {
      if (settled) {
        return
      }
      settled = true
      detachTimersAndListeners()
      const pendingKill = pendingPostAuthKill ?? (kill ? invokeKillProcessTree() : null)
      const finish = (): void => {
        child.off('error', onError)
        void spawnConfig.interactiveLogin?.cleanup()
        callback()
      }
      if (pendingKill) {
        void pendingKill.then(finish)
      } else {
        finish()
      }
    }

    cancellation.setSpawnedCancel(() => {
      // Rejecting after credential changes would roll back an authenticated home.
      // Without a baseline, an existing WSL credential cannot justify refusing cancellation.
      if (settled || authenticated()) {
        return false
      }
      settle(() => rejectPromise(new Error(CODEX_LOGIN_CANCELLED_MESSAGE)), true)
      return true
    })

    timeout = setTimeout(() => {
      const error = new HostCopyError('codexSignInTimedOut')
      settle(() => rejectPromise(Object.assign(error, { signInOutcome: 'timeout' })), true)
    }, loginTimeoutMs)

    // After credentials change, stop lingering Windows login processes that hold home files open.
    if (process.platform === 'win32' && !wslInfo) {
      authWatchInterval = setInterval(() => {
        if (!authenticated()) {
          return
        }
        if (authWatchInterval) {
          clearInterval(authWatchInterval)
          authWatchInterval = null
        }
        postAuthExitTimeout = setTimeout(() => {
          postAuthKillStarted = true
          pendingPostAuthKill = invokeKillProcessTree().finally(() => {
            pendingPostAuthKill = null
          })
        }, WINDOWS_LOGIN_POST_AUTH_EXIT_GRACE_MS)
      }, WINDOWS_LOGIN_AUTH_POLL_INTERVAL_MS)
    }

    const onError = (error: Error): void => {
      settle(() => {
        const isEnoent = (error as NodeJS.ErrnoException).code === 'ENOENT'
        // ENOENT can mean the CLI or its Node interpreter is missing.
        const failure = isEnoent
          ? codexLoginSpawnError(spawnConfig.codexCommand)
          : new Error(error.message)
        if (wslInfo || !isEnoent) {
          withSignInReason(failure, wslInfo ? 'wsl_setup' : 'cli_unrunnable')
        }
        rejectPromise(failure)
      })
    }

    const onClose = async (closeEventCode: number | null): Promise<void> => {
      if (settled) {
        return
      }
      // The process already exited; stop timers before async exit/credential reads.
      detachTimersAndListeners()
      const relayExitCode = spawnConfig.interactiveLogin
        ? await spawnConfig.interactiveLogin.readExitCode()
        : undefined
      if (settled) {
        return
      }
      const code = typeof relayExitCode === 'string' ? 1 : (relayExitCode ?? closeEventCode)
      const failure = await resolveCodexLoginCloseError({
        authJsonPath,
        initialSnapshot: initialAuthSnapshot,
        hasBaseline: !wslInfo,
        postAuthKillStarted,
        code,
        exitCodeUnknown: spawnConfig.interactiveLogin !== null && relayExitCode === null,
        output: wslInfo ? output : redactProviderTokens(output)
      })
      if (failure && code !== 0) {
        if (hasOAuthDenialText(output)) {
          Object.assign(failure, { signInOutcome: 'refused' })
        } else if (/^Error logging in: Login cancelled$/m.test(output)) {
          withSignInReason(failure, 'taken_over')
        } else {
          withSignInReason(
            failure,
            typeof relayExitCode === 'string' ? relayExitCode : loginFailureReason(output)
          )
        }
      }
      settle(() => (failure ? rejectPromise(failure) : resolvePromise()))
    }

    child.stdout?.on('data', readStdout)
    child.stderr?.on('data', readStderr)
    child.on('error', onError)
    child.on('close', onClose)
  })
}

function createHostLoginSpawn(
  hostEnv: Record<string, string>,
  envToDelete: string[],
  deviceAuth: boolean,
  codexCommand: string
) {
  const inherited = { ...process.env }
  deleteEnvKeys(inherited, [...envToDelete, ...Object.keys(hostEnv)])
  const loginArgs = [
    ...CODEX_FILE_AUTH_STORE_ARGS,
    ...(deviceAuth ? ['login', '--device-auth'] : ['login'])
  ]
  // Windows login needs a console to read paste-code and device-auth prompts.
  const interactiveLogin =
    process.platform === 'win32'
      ? buildWindowsHostInteractiveLoginSpawn(codexCommand, loginArgs)
      : null
  const { spawnCmd, spawnArgs } = interactiveLogin
    ? { spawnCmd: interactiveLogin.command, spawnArgs: interactiveLogin.args }
    : getSpawnArgsForWindows(codexCommand, loginArgs)
  return {
    command: spawnCmd,
    args: spawnArgs,
    env: withCliRuntimeOnPath(codexCommand, { ...inherited, ...hostEnv }),
    codexCommand,
    interactiveLogin
  }
}

async function assertWslCodexCliAvailable(wslInfo: {
  distro: string
  linuxPath: string
}): Promise<void> {
  // Include the login PATH so nvm-installed CLIs can be found.
  const result = await runWslProcess({
    distro: wslInfo.distro,
    loginPath: 'preferred',
    script: buildWslCodexAvailabilityScript(),
    // POSIX command lookup; declared because the payload is opaque here.
    shell: 'sh',
    timeoutMs: WSL_CODEX_AVAILABILITY_TIMEOUT_MS
  })
  if (result.code !== 0 && !result.environmentResolved) {
    // An unresolved login environment cannot prove the CLI is absent (#9725).
    const error = new Error('Could not check the Codex CLI in WSL. Try again.')
    throw withSignInReason(error, 'wsl_setup')
  }
  if (result.code !== 0 || result.timedOut) {
    const error = new Error(
      `Codex CLI is not available in WSL ${wslInfo.distro}. Install Codex in that distro or switch Account location to Windows.`,
      { cause: new Error(result.stderr.trim() || `codex lookup exited with ${result.code}`) }
    )
    throw withSignInReason(error, result.timedOut ? 'wsl_setup' : 'cli_missing')
  }
}
