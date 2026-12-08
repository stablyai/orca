import { join } from 'node:path'
import type { WindowsHostInteractiveLoginSpawn } from '../../providers/shell-launch/windows/windows-interactive-login-spawn'
import { buildWindowsHostInteractiveLoginSpawn } from '../../providers/shell-launch/windows/windows-interactive-login-spawn'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { resolveCodexCommandAsync } from '../../codex-cli/command'
import { codexSpawnEnoent } from '../../codex-cli/windows-only-agent-cli'
import { getSpawnArgsForWindows } from '../../../shared/shell/launch/windows-batch-spawn'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { parseCodexLoginAuthUrl } from './codex-login-auth-url'
import { DEVICE_AUTH_TIMEOUT_MS, parseCodexDeviceAuthPrompt } from './codex-device-auth-prompt'
import { loginAuthChanged, readLoginAuthSnapshot } from './codex-login-auth-snapshot'
import {
  buildWslCodexAvailabilityScript,
  buildWslCodexLoginArgs,
  WSL_CODEX_AVAILABILITY_TIMEOUT_MS
} from '../../codex-cli/wsl-codex-command'
import type {
  CodexLoginChild,
  CodexLoginSessionDependencies,
  CodexLoginSpawnRequest,
  LoginCancellation
} from './codex-login-types'

export type { CodexLoginChild, CodexLoginSpawnRequest }
import { codexLoginEnvironment } from './codex-login-environment'

// Allow copied-link sign-ins to finish across browsers and password managers.
const LOGIN_TIMEOUT_MS = 180_000
const MAX_LOGIN_OUTPUT_CHARS = 4_000
const WINDOWS_LOGIN_AUTH_POLL_INTERVAL_MS = 500
const WINDOWS_LOGIN_POST_AUTH_EXIT_GRACE_MS = 5_000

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
  if (wslInfo) {
    await assertWslCodexCliAvailable(wslInfo)
  } else {
    hostCodexCommand = await resolveCodexCommandAsync()
  }
  // Reauthentication requires changed credential bytes; avoid pre-spawn UNC reads for WSL.
  const authJsonPath = join(managedHomePath, 'auth.json')
  const initialAuthSnapshot = wslInfo ? null : readLoginAuthSnapshot(authJsonPath)
  const authenticated = () =>
    !wslInfo && loginAuthChanged(initialAuthSnapshot, readLoginAuthSnapshot(authJsonPath))
  if (cancellation.isCancelled()) {
    throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
  }

  if (dependencies.copyLink && !deviceAuth) {
    const { copyCodexLoginLink } = await import('./codex-copy-login')
    if (cancellation.isCancelled()) {
      throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
    }
    return copyCodexLoginLink({
      command: wslInfo ? dependencies.wslCommand : (hostCodexCommand ?? 'codex'),
      home: managedHomePath,
      wsl: wslInfo,
      timeoutMs: loginTimeoutMs,
      cancellation,
      authenticated,
      onAuthUrl: dependencies.onAuthUrl
    })
  }

  // Stock WSL distros may lack a browser opener.
  const openAuthUrl = wslInfo ? (dependencies.openWslAuthUrl ?? null) : null

  const spawnConfig = wslInfo
    ? {
        command: dependencies.wslCommand,
        args: buildWslCodexLoginArgs(wslInfo.distro, wslInfo.linuxPath, {
          orcaOpensSignInLink: dependencies.copyLink || openAuthUrl !== null
        }),
        env: process.env,
        codexCommand: 'codex',
        interactiveLogin: null
      }
    : await createHostLoginSpawn(
        managedHomePath,
        deviceAuth !== null,
        hostCodexCommand ?? 'codex'
      )
  // Checked after the spawn config, which may await CLI path resolution.
  if (cancellation.isCancelled()) {
    throw new Error(CODEX_LOGIN_CANCELLED_MESSAGE)
  }
  await new Promise<void>((resolvePromise, rejectPromise) => {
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

    const timeoutError = new Error('Codex sign-in took too long to finish. Please try again.')
    timeout = setTimeout(() => {
      settle(() => rejectPromise(timeoutError), true)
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
        const message = isEnoent
          ? codexSpawnEnoent(spawnConfig.codexCommand).message
          : error.message
        rejectPromise(new Error(message))
      })
    }

    const onClose = async (closeEventCode: number | null): Promise<void> => {
      const code = (await spawnConfig.interactiveLogin?.readExitCode()) ?? closeEventCode
      settle(() => {
        // A forced post-auth exit remains successful unless credentials are definitively absent.
        // An unreadable snapshot cannot revoke success and trigger destructive rollback.
        if (code === 0 || (postAuthKillStarted && readLoginAuthSnapshot(authJsonPath) !== null)) {
          resolvePromise()
          return
        }
        const trimmedOutput = output.trim()
        rejectPromise(
          new Error(
            trimmedOutput
              ? `Codex login failed: ${trimmedOutput}`
              : `Codex login exited with code ${code ?? 'unknown'}.`
          )
        )
      })
    }

    child.stdout?.on('data', readStdout)
    child.stderr?.on('data', readStderr)
    child.on('error', onError)
    child.on('close', onClose)
  })
}

async function createHostLoginSpawn(
  managedHomePath: string,
  deviceAuth: boolean,
  codexCommand: string
): Promise<{
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  codexCommand: string
  interactiveLogin: WindowsHostInteractiveLoginSpawn | null
}> {
  const loginArgs = deviceAuth ? ['login', '--device-auth'] : ['login']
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
    env: await codexLoginEnvironment(codexCommand, managedHomePath),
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
    throw new Error('Could not check the Codex CLI in WSL. Try again.')
  }
  if (result.code !== 0 || result.timedOut) {
    throw new Error(
      `Codex CLI is not available in WSL ${wslInfo.distro}. Install Codex in that distro or switch Account location to Windows.`,
      { cause: new Error(result.stderr.trim() || `codex lookup exited with ${result.code}`) }
    )
  }
}
