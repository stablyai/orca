// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  NATIVE_CHAT_SIGN_IN_ENV_TIMEOUT_MS,
  readNativeChatSignInEnv,
  useNativeChatTerminalSignIn
} from './native-chat-terminal-sign-in'
import type { NativeChatHostCommandTerminal } from './native-chat-host-command-terminal'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const callStructuredAgentSession = vi.hoisted(() => vi.fn())
const resolveTerminalCreatedShell = vi.hoisted(() => vi.fn())
const host = vi.hoisted(() => ({
  status: { hostPlatform: 'win32', terminalWindowsShell: 'powershell.exe' },
  wslWorktree: false
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession
}))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('@/store/terminals/tabs/creation/terminal-created-shell', () => ({
  resolveTerminalCreatedShell
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeHostStatusEntry: () => ({ status: host.status })
}))
vi.mock('@/store/terminals/tabs/creation/terminal-workspace-routing', () => ({
  worktreeUsesWslPath: () => host.wslWorktree
}))

afterEach(() => {
  vi.useRealTimers()
  callStructuredAgentSession.mockReset()
  resolveTerminalCreatedShell.mockReset()
  Object.assign(host, {
    status: { hostPlatform: 'win32', terminalWindowsShell: 'powershell.exe' },
    wslWorktree: false
  })
})

async function pressSignIn(
  target: RuntimeClientTarget
): Promise<Record<string, string> | undefined> {
  let readEnv: (() => Promise<Record<string, string> | undefined>) | undefined
  const terminal: NativeChatHostCommandTerminal = {
    opening: false,
    open: async (_command, read) => {
      readEnv = read
      return true
    }
  }
  const { result } = renderHook(() =>
    useNativeChatTerminalSignIn(
      { agent: 'antigravity', sessionId: 'session-1', target, worktreeId: 'w' },
      terminal,
      'agy login',
      null
    )
  )
  result.current?.signIn()
  return readEnv?.()
}

const staticEnv = { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
const pinnedEnv = { ...staticEnv, AGY_HOME: 'C:\\alt\\home' }

it("keeps the static login env when the local sign-in tab's project runtime is WSL", async () => {
  callStructuredAgentSession.mockResolvedValue({ env: { AGY_HOME: 'C:\\alt\\home' } })
  resolveTerminalCreatedShell.mockReturnValue({ createdShellOverride: 'wsl.exe' })
  await expect(pressSignIn({ kind: 'local' })).resolves.toEqual(staticEnv)
  expect(callStructuredAgentSession).not.toHaveBeenCalled()
  expect(resolveTerminalCreatedShell).toHaveBeenCalledWith({}, 'w', undefined, undefined, undefined)

  resolveTerminalCreatedShell.mockReturnValue({ createdShellOverride: 'powershell.exe' })
  await expect(pressSignIn({ kind: 'local' })).resolves.toEqual(pinnedEnv)
  resolveTerminalCreatedShell.mockReturnValue({ createdShellOverride: undefined })
  await expect(pressSignIn({ kind: 'local' })).resolves.toEqual(pinnedEnv)
})

it('keeps the static login env when a Windows runtime host opens the sign-in in WSL', async () => {
  callStructuredAgentSession.mockResolvedValue({ env: { AGY_HOME: 'C:\\alt\\home' } })
  const target: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }
  host.status.terminalWindowsShell = 'C:\\Windows\\System32\\wsl.exe'
  await expect(pressSignIn(target)).resolves.toEqual(staticEnv)
  host.status.terminalWindowsShell = 'powershell.exe'
  host.wslWorktree = true
  await expect(pressSignIn(target)).resolves.toEqual(staticEnv)
  expect(callStructuredAgentSession).not.toHaveBeenCalled()

  host.wslWorktree = false
  await expect(pressSignIn(target)).resolves.toEqual(pinnedEnv)
  host.status = { hostPlatform: 'linux', terminalWindowsShell: 'wsl.exe' }
  await expect(pressSignIn(target)).resolves.toEqual(pinnedEnv)
})

it('merges the account home the host pins over the agent login env', async () => {
  callStructuredAgentSession.mockResolvedValue({ env: { AGY_HOME: '/alt/home' } })

  await expect(
    readNativeChatSignInEnv({ kind: 'local' }, 'session-1', 'antigravity')
  ).resolves.toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: 'true', AGY_HOME: '/alt/home' })
  expect(callStructuredAgentSession).toHaveBeenCalledWith(
    { kind: 'local' },
    'agentSession.signInEnv',
    { sessionId: 'session-1' }
  )
})

it('opens with the static login env when the host does not answer in time', async () => {
  vi.useFakeTimers()
  callStructuredAgentSession.mockReturnValue(new Promise(() => {}))

  const env = readNativeChatSignInEnv({ kind: 'local' }, 'session-1', 'antigravity')
  await vi.advanceTimersByTimeAsync(NATIVE_CHAT_SIGN_IN_ENV_TIMEOUT_MS)

  await expect(env).resolves.toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' })
})

it('opens without an env when the read times out for an agent with no login env', async () => {
  vi.useFakeTimers()
  callStructuredAgentSession.mockReturnValue(new Promise(() => {}))

  const env = readNativeChatSignInEnv({ kind: 'local' }, 'session-1', 'kimi')
  await vi.advanceTimersByTimeAsync(NATIVE_CHAT_SIGN_IN_ENV_TIMEOUT_MS)

  await expect(env).resolves.toBeUndefined()
})
