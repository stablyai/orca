import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import {
  readRuntimeStatuses,
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { AppState } from '@/store/types'
import { worktreeUsesWslPath } from '@/store/terminals/tabs/creation/terminal-workspace-routing'
import { resolveTerminalCreatedShell } from '@/store/terminals/tabs/creation/terminal-created-shell'
import { agentSessionSignInEnv } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { isWslShellName } from '../../../../../shared/shell/launch/local-windows-terminal-runtime'
import type { NativeChatHostCommandTerminal } from './native-chat-host-command-terminal'
import type { NativeChatSignIn } from './native-chat-host-setup'

/** A slow host must not hold the press: the sign-in opens with the agent's own env instead. */
export const NATIVE_CHAT_SIGN_IN_ENV_TIMEOUT_MS = 3_000

/** The sign-in terminal's env: the agent's own, plus the account home the chat's launch pins. */
export async function readNativeChatSignInEnv(
  target: RuntimeClientTarget,
  sessionId: string,
  agent: string
): Promise<Record<string, string> | undefined> {
  // An older host has no such read; its sign-in uses the terminal's own home, as before.
  const pinned = await withTimeout(
    callStructuredAgentSession(target, 'agentSession.signInEnv', {
      sessionId
    }).then(
      (answer): Record<string, string> | undefined => answer.env,
      (error: unknown) => {
        if (!isMethodMissing(error, HOSTS_BEFORE.v1_4_292)) {
          console.warn('[native-chat] sign-in opens without the chat account home', error)
        }
        return undefined
      }
    ),
    NATIVE_CHAT_SIGN_IN_ENV_TIMEOUT_MS,
    undefined
  )
  const env = { ...agentSessionSignInEnv(agent), ...pinned }
  return Object.keys(env).length > 0 ? env : undefined
}

/** Whether the sign-in terminal runs in WSL on a Windows host. The host's account home is a Windows
 *  path WSLENV forwards untranslated, so it keeps the agent's own home there. */
export function nativeChatSignInRunsInWsl(
  state: AppState,
  statuses: RuntimeStatuses,
  target: RuntimeClientTarget,
  worktreeId: string
): boolean {
  if (target.kind === 'local') {
    // The shell the sign-in tab gets, from the repo's project runtime as createTab resolves it.
    const { createdShellOverride } = resolveTerminalCreatedShell(
      state,
      worktreeId,
      undefined,
      undefined,
      undefined
    )
    return isWslShellName(createdShellOverride)
  }
  const status = lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, target.environmentId))
  return (
    status?.hostPlatform === 'win32' &&
    (isWslShellName(status.terminalWindowsShell ?? undefined) ||
      worktreeUsesWslPath(state, worktreeId))
  )
}

/** Sign-in by running `command` in a terminal on the chat's host, signed into the chat's account. */
export function useNativeChatTerminalSignIn(
  input: {
    agent: string
    sessionId: string
    target: RuntimeClientTarget
    worktreeId: string | null
  },
  terminal: NativeChatHostCommandTerminal | null,
  command: string | null,
  displayCommand: string | null
): NativeChatSignIn | null {
  const { agent, sessionId, target, worktreeId } = input
  return useMemo(
    () =>
      command && terminal
        ? {
            signingIn: terminal.opening,
            signIn: () =>
              void terminal.open(command, () =>
                worktreeId !== null &&
                nativeChatSignInRunsInWsl(
                  useAppStore.getState(),
                  readRuntimeStatuses(),
                  target,
                  worktreeId
                )
                  ? Promise.resolve(agentSessionSignInEnv(agent))
                  : readNativeChatSignInEnv(target, sessionId, agent)
              ),
            loginCommand: displayCommand ?? command
          }
        : null,
    [agent, sessionId, target, worktreeId, command, displayCommand, terminal]
  )
}
