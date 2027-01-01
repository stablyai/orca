import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  runCodexAppServerSession,
  type CodexAppServerRpc
} from '../../app-server/codex-app-server-session'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { runAsWslMovedChat } from '../../../wsl/host-lifecycle/wsl-moved-chat-scope'
import { agentSessionPinnedLaunchDirectory } from '../../../runtime/agent-session/records/agent-session-record-launch-directory'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-path-blocked-distro'
import { resolveHiddenProbeCwdAsync } from '../../../lib/hidden-probe-cwd'
import { isNativeLocalLocation as supportsCodexStructuredLocation } from '../../../../shared/execution-host/execution-host'
import { agentDrivesSession } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-provider-support'
import { CODEX_STRUCTURED_AGENT } from '../launch/codex-structured-agent-definition'
import { codexStructuredLaunchArgs } from '../launch/codex-structured-launch-args'
import {
  resolveCodexStructuredInvocation,
  type CodexStructuredInvocationDeps
} from '../launch/codex-structured-launch-resolution'
import {
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
} from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../../codex-cli/codex-read-only-app-server-args'
import type { CodexSession } from './codex-structured-session-state'
import { sleep } from '#shared/timers/sleep'

export type CodexProviderInvocationDeps = CodexStructuredInvocationDeps & {
  resolveLaunchArgs: () => Promise<string[]> | string[]
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
}

/** The chat's pinned launch directory when it still exists, else the hidden probe directory. */
export async function codexProviderProbeCwd(
  record: AgentSessionRecord,
  deps: CodexProviderInvocationDeps,
  passive = false
): Promise<string> {
  const cwd = resolve(
    agentSessionPinnedLaunchDirectory(record) ??
      (await deps.resolveWorkspacePath(record.location.workspaceId))
  )
  try {
    const asleep =
      passive &&
      (await runAsWslMovedChat(record.location, () => blockedWslDistroForPath(cwd))) !== null
    if (!asleep && (await stat(cwd)).isDirectory()) {
      return cwd
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  return resolveHiddenProbeCwdAsync()
}

const RENAME_TIMEOUT_MS = 15_000
// Older Codex refuses a name until the thread's first record reaches disk; give a fresh
// conversation two short chances, then leave the name for the user's next rename.
const EMPTY_ROLLOUT = /\brollout at .+ is empty\b/i
const EMPTY_ROLLOUT_RETRY_DELAYS_MS = [50, 200] as const

async function setThreadName(
  request: CodexAppServerRpc['request'],
  threadId: string,
  name: string
): Promise<void> {
  for (const delay of EMPTY_ROLLOUT_RETRY_DELAYS_MS) {
    try {
      await request('thread/name/set', { threadId, name }, { timeoutMs: RENAME_TIMEOUT_MS })
      return
    } catch (error) {
      if (!(error instanceof Error) || !EMPTY_ROLLOUT.test(error.message)) {
        throw error
      }
      await sleep(delay)
    }
  }
  await request('thread/name/set', { threadId, name }, { timeoutMs: RENAME_TIMEOUT_MS })
}

/** Codex's own /rename is `thread/name/set`. It names an unloaded thread straight in the
 *  account's thread store, so a chat at rest takes it from a short-lived app-server without
 *  resuming the thread. */
export async function renameCodexProviderSession(input: {
  session: CodexSession | undefined
  record: AgentSessionRecord
  providerSessionId: string
  name: string
  invocation?: CodexProviderInvocationDeps
}): Promise<void> {
  const { session, providerSessionId, name } = input
  const live = session && !session.ended && !session.connection.closed ? session : null
  if (live?.threadId === providerSessionId) {
    // Ephemeral threads reject metadata updates in Codex and never appear in its history.
    if (live.ephemeral) {
      return
    }
    await setThreadName(
      (method, params, options) => live.connection.request(method, params, options),
      providerSessionId,
      name
    )
    return
  }
  const { record, invocation } = input
  if (
    record.provider !== 'codex' ||
    !supportsCodexStructuredLocation(record.location) ||
    !agentDrivesSession({ definition: () => CODEX_STRUCTURED_AGENT }, record)
  ) {
    throw new Error('unsupported Codex rename location, account or handles')
  }
  if (!invocation) {
    throw new Error('Codex rename invocation is not configured')
  }
  await runCodexProviderAppServer(record, invocation, { timeoutMs: RENAME_TIMEOUT_MS }, (rpc) =>
    setThreadName(rpc.request, providerSessionId, name)
  )
}

/** Runs one short-lived app-server for a chat at rest, launched as the chat is (configured
 *  command, arguments and environment, pinned home and directory) without resuming its thread. */
export async function runCodexProviderAppServer<T>(
  record: AgentSessionRecord,
  invocation: CodexProviderInvocationDeps,
  options: {
    timeoutMs: number
    signal?: AbortSignal
    experimentalApi?: boolean
    onNotificationFrame?: (frame: unknown) => void
    /** Another home than the chat's, e.g. the source of a mirrored home's config. */
    codexHome?: string
    /** A read nobody asked for: runs outside the chat's folder rather than boot its distro. */
    passive?: boolean
  },
  body: (rpc: CodexAppServerRpc, cwd: string) => Promise<T>
): Promise<T> {
  const {
    codexHome = requireLegacyAgentSessionAccountHome(record.accountHome).path,
    passive,
    ...session
  } = options
  options.signal?.throwIfAborted()
  const cwd = await waitForPromiseWithSignal(
    codexProviderProbeCwd(record, invocation, passive),
    options.signal
  )
  const { command, prefixArgs, environment } = await waitForPromiseWithSignal(
    resolveCodexStructuredInvocation({
      ...invocation,
      ...(options.signal ? { signal: options.signal } : {}),
      resolveWorkingDirectory: () => cwd
    }),
    options.signal
  )
  const args = codexStructuredLaunchArgs(
    await waitForPromiseWithSignal(Promise.resolve(invocation.resolveLaunchArgs()), options.signal)
  )
  options.signal?.throwIfAborted()
  const env = Object.fromEntries(
    Object.entries(environment ?? {}).filter(
      (entry): entry is [string, string] => entry[1] !== undefined
    )
  )
  return runCodexAppServerSession(
    {
      command,
      args: [...prefixArgs, ...args, ...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS],
      cwd,
      cliPath: command,
      env: { ...env, CODEX_HOME: codexHome },
      envToDelete: [NATIVE_CHAT_SCRATCH_DIR_ENV, LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV],
      ...session
    },
    (rpc) => body(rpc, cwd)
  )
}
