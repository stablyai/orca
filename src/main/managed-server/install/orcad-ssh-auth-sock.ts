// Runtime refresh and deferred takeover coordination for the stable managed-orcad SSH_AUTH_SOCK symlink (#47388).
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { execCommand, isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { OrcadFenceLostError } from '../activation/orcad-activation-fence-scope'
import { isSshOrcadHostTarget, type OrcadHostTransport } from './orcad-host-transport'
import {
  ORCAD_LAUNCH_BLOCKED_MARKER,
  ORCAD_LAUNCH_REUSED_MARKER,
  ORCAD_LAUNCH_SPAWNED_MARKER
} from './orcad-remote-pid-marker'
import {
  allocOrcadSshAuthOwnerSeq,
  ORCA_SSH_AUTH_SOCK_DEFERRED_MARKER,
  ORCA_SSH_AUTH_SOCK_NEEDS_REFRESH_MARKER,
  ORCA_SSH_AUTH_SOCK_UNAVAILABLE_MARKER,
  orcadPrepareLaunchSshAuthSockCommand,
  orcadRefreshSshAuthSockCommand,
  orcadSshAuthOwnerId,
  parsePreparedLaunchSshAuthSock,
  type PreparedLaunchSshAuthSock
} from './orcad-ssh-auth-sock-command'

export * from './orcad-ssh-auth-sock-command'

const REFRESH_TIMEOUT_MS = 10_000
const MAX_UNFENCED_INITIAL_ERROR_RETRIES = 2
const DEFERRED_TAKEOVER_DELAYS_MS = [5_000, 10_000, 20_000, 30_000] as const
const MAX_ERROR_RETRY_DELAY_MS = 5 * 60_000

const deferredTakeoverByConnection = new WeakMap<
  OrcadHostTransport,
  { token: number; cancel: () => void }
>()
let nextDeferredTakeoverToken = 0

type RefreshSshAuthSockContext = {
  connection: OrcadHostTransport
  host: RemoteHostPlatform
  userDataDir: string
  signal?: AbortSignal
  retryDelayMs?: readonly number[]
}

type SshAuthRefreshState = {
  token: number
  attempt: number
  unavailableStreak: number
  execErrorStreak: number
  expectedIncarnation?: string
}

function isConnectionActiveForGeneration(
  connection: OrcadHostTransport,
  generation: number,
  signal?: AbortSignal
): boolean {
  if (signal?.aborted || connection.isDisposed?.() === true) {
    return false
  }
  if (connection.getConnectGeneration() !== generation) {
    return false
  }
  if (connection.hasPersistentAgentForwarding?.() !== true) {
    return false
  }
  const status = connection.getState?.().status
  return status === undefined || status === 'connected'
}

const INCARNATION_VALUE_RE = /^((?:[0-9a-f]{8}|base):(?:[0-9a-f]{8}|0))\b/

function parseFencedIncarnation(output: string, marker: string): string | null {
  const prefix = `${marker}:`
  let searchFrom = 0
  while (true) {
    const index = output.indexOf(prefix, searchFrom)
    if (index === -1) {
      return null
    }
    const match = INCARNATION_VALUE_RE.exec(output.slice(index + prefix.length))
    if (match) {
      return match[1]
    }
    searchFrom = index + 1
  }
}

function scheduleDeferredSshAuthTakeover(
  context: RefreshSshAuthSockContext,
  generation: number,
  state: SshAuthRefreshState
): void {
  const { token, attempt, execErrorStreak } = state
  const current = deferredTakeoverByConnection.get(context.connection)
  if (current?.token !== token) {
    return
  }
  current.cancel()
  if (!isConnectionActiveForGeneration(context.connection, generation, context.signal)) {
    deferredTakeoverByConnection.delete(context.connection)
    return
  }
  const delays = context.retryDelayMs ?? DEFERRED_TAKEOVER_DELAYS_MS
  // Back off rather than stop: exec can recover (e.g. a freed MaxSessions slot) without a reconnect.
  const delayMs = Math.min(
    delays[Math.min(attempt, delays.length - 1)] *
      2 ** Math.max(0, execErrorStreak - MAX_UNFENCED_INITIAL_ERROR_RETRIES),
    MAX_ERROR_RETRY_DELAY_MS
  )
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const onAbort = (): void => cancel()
  const cancel = (): void => {
    if (cancelled) {
      return
    }
    cancelled = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    context.signal?.removeEventListener('abort', onAbort)
  }
  deferredTakeoverByConnection.set(context.connection, { token, cancel })
  context.signal?.addEventListener('abort', onAbort, { once: true })
  timer = setTimeout(() => {
    timer = null
    if (cancelled || deferredTakeoverByConnection.get(context.connection)?.token !== token) {
      return
    }
    context.signal?.removeEventListener('abort', onAbort)
    if (!isConnectionActiveForGeneration(context.connection, generation, context.signal)) {
      deferredTakeoverByConnection.delete(context.connection)
      return
    }
    void refreshManagedOrcadSshAuthSockInternal(context, { ...state, attempt: attempt + 1 })
  }, delayMs)
  timer.unref?.()
}

async function refreshManagedOrcadSshAuthSockInternal(
  context: RefreshSshAuthSockContext,
  state: SshAuthRefreshState
): Promise<void> {
  const { token, attempt, unavailableStreak, execErrorStreak, expectedIncarnation } = state
  if (context.connection.hasPersistentAgentForwarding?.() !== true) {
    return
  }
  const generation = context.connection.getConnectGeneration()
  const ownerId = orcadSshAuthOwnerId(context.connection.getTarget?.()?.id)
  const command = orcadRefreshSshAuthSockCommand(context.host, context.userDataDir, {
    ownerId,
    expectedIncarnation
  })
  if (!command) {
    return
  }
  try {
    const output = await execCommand(context.connection, command, {
      wrapCommand: context.host.commandDialect !== 'powershell',
      timeoutMs: REFRESH_TIMEOUT_MS,
      signal: context.signal
    })
    if (deferredTakeoverByConnection.get(context.connection)?.token !== token) {
      return
    }
    const deferredIncarnation = parseFencedIncarnation(output, ORCA_SSH_AUTH_SOCK_DEFERRED_MARKER)
    const unavailableIncarnation = parseFencedIncarnation(
      output,
      ORCA_SSH_AUTH_SOCK_UNAVAILABLE_MARKER
    )
    const nextUnavailableStreak = deferredIncarnation ? 0 : unavailableStreak + 1
    const retryIncarnation =
      deferredIncarnation ??
      (unavailableIncarnation && unavailableStreak < MAX_UNFENCED_INITIAL_ERROR_RETRIES
        ? unavailableIncarnation
        : null)
    if (
      retryIncarnation &&
      isConnectionActiveForGeneration(context.connection, generation, context.signal)
    ) {
      scheduleDeferredSshAuthTakeover(context, generation, {
        token,
        attempt,
        unavailableStreak: nextUnavailableStreak,
        execErrorStreak: 0,
        expectedIncarnation: retryIncarnation
      })
    } else {
      deferredTakeoverByConnection.get(context.connection)?.cancel()
      deferredTakeoverByConnection.delete(context.connection)
    }
  } catch (error) {
    if (execErrorStreak <= MAX_UNFENCED_INITIAL_ERROR_RETRIES) {
      console.warn('[ssh] Could not refresh remote SSH_AUTH_SOCK symlink:', error)
    }
    if (
      ((expectedIncarnation !== undefined && unavailableStreak === 0) ||
        attempt < MAX_UNFENCED_INITIAL_ERROR_RETRIES) &&
      deferredTakeoverByConnection.get(context.connection)?.token === token &&
      isConnectionActiveForGeneration(context.connection, generation, context.signal)
    ) {
      scheduleDeferredSshAuthTakeover(context, generation, {
        ...state,
        execErrorStreak: execErrorStreak + 1
      })
    }
  }
}

/** Prepares the stable SSH_AUTH_SOCK symlink out-of-band so orcadLaunchCommand stays well within Windows' 32 KB limit. */
export async function prepareOrcadLaunchSshAuth(
  target: { conn: OrcadHostTransport; host: RemoteHostPlatform; signal?: AbortSignal },
  userDataDir: string,
  runCommand: (
    execTarget: { conn: OrcadHostTransport; host: RemoteHostPlatform; signal?: AbortSignal },
    command: string
  ) => Promise<string> = (execTarget, command) =>
    execCommand(execTarget.conn, command, {
      wrapCommand: execTarget.host.commandDialect !== 'powershell',
      timeoutMs: REFRESH_TIMEOUT_MS,
      signal: execTarget.signal
    })
): Promise<{
  options: { preparedSshAuthSock?: PreparedLaunchSshAuthSock | null }
  handleLaunchError: (
    error: unknown,
    execTarget: { conn: OrcadHostTransport; host: RemoteHostPlatform; signal?: AbortSignal }
  ) => Promise<void>
  handleDeferred: (
    outputLines: readonly string[],
    execTarget: { conn: OrcadHostTransport; host: RemoteHostPlatform; signal?: AbortSignal },
    dataDir: string
  ) => Promise<void>
}> {
  const launchTarget = target.conn.getTarget?.()
  const stableSshAuthSock = Boolean(launchTarget && isSshOrcadHostTarget(launchTarget))
  const persistentForwarding = target.conn.hasPersistentAgentForwarding?.() === true
  let preparedSshAuthSock: PreparedLaunchSshAuthSock | null = null
  // Skip preparation when persistent forwarding is disabled so non-forwarded SSH sessions keep SSH_AUTH_SOCK untouched (e.g., unset for shell-managed agents).
  if (stableSshAuthSock && persistentForwarding) {
    const ownerId = orcadSshAuthOwnerId(launchTarget?.id)
    const ownerSeq = allocOrcadSshAuthOwnerSeq()
    const command = orcadPrepareLaunchSshAuthSockCommand(target.host, userDataDir, {
      ownerId,
      ownerSeq,
      persistentForwarding
    })
    if (command) {
      try {
        const output = await runCommand(target, command)
        preparedSshAuthSock = parsePreparedLaunchSshAuthSock(output, userDataDir)
      } catch (error) {
        if (error instanceof OrcadFenceLostError) {
          throw error
        }
        console.warn('[ssh] Could not prepare stable remote SSH_AUTH_SOCK symlink:', error)
      }
    }
  }
  const cleanupUnpublishedCandidate = async (execTarget: {
    conn: OrcadHostTransport
    host: RemoteHostPlatform
    signal?: AbortSignal
  }): Promise<void> => {
    if (!preparedSshAuthSock) {
      return
    }
    const scriptQ = quotePosixShell(preparedSshAuthSock.scriptPath)
    const sockQ = quotePosixShell(preparedSshAuthSock.sockPath)
    const rmCmd =
      preparedSshAuthSock.kind === 'iso'
        ? `rm -f ${sockQ} ${sockQ}.owner ${sockQ}.gen ${scriptQ} 2>/dev/null || :`
        : `rm -f ${scriptQ} 2>/dev/null || :`
    try {
      await runCommand(execTarget, rmCmd)
    } catch (error) {
      if (error instanceof OrcadFenceLostError) {
        throw error
      }
      // Best-effort cleanup of an unpublished candidate and sync script.
    }
  }
  return {
    options: { preparedSshAuthSock },
    handleLaunchError: async (error, execTarget) => {
      if (!isSshCommandExitError(error)) {
        return
      }
      const lines = error.stdout.split(/\r?\n/u).map((line) => line.trim())
      if (
        !lines.includes(ORCAD_LAUNCH_SPAWNED_MARKER) &&
        lines.includes(ORCAD_LAUNCH_BLOCKED_MARKER)
      ) {
        await cleanupUnpublishedCandidate(execTarget)
      }
    },
    handleDeferred: async (outputLines, execTarget, dataDir) => {
      if (!outputLines.includes(ORCAD_LAUNCH_SPAWNED_MARKER)) {
        await cleanupUnpublishedCandidate(execTarget)
      }
      if (
        stableSshAuthSock &&
        (outputLines.includes(ORCAD_LAUNCH_REUSED_MARKER) ||
          (outputLines.includes(ORCAD_LAUNCH_SPAWNED_MARKER) &&
            outputLines.includes(ORCA_SSH_AUTH_SOCK_NEEDS_REFRESH_MARKER)))
      ) {
        await refreshManagedOrcadSshAuthSock({
          connection: execTarget.conn,
          host: execTarget.host,
          userDataDir: dataDir,
          signal: execTarget.signal
        })
      }
    }
  }
}

/** Refreshes the remote stable SSH_AUTH_SOCK symlink whenever a persistent SSH session connects or recovers. */
export async function refreshManagedOrcadSshAuthSock(
  context: RefreshSshAuthSockContext
): Promise<void> {
  const token = ++nextDeferredTakeoverToken
  deferredTakeoverByConnection.get(context.connection)?.cancel()
  deferredTakeoverByConnection.set(context.connection, { token, cancel: () => {} })
  await refreshManagedOrcadSshAuthSockInternal(context, {
    token,
    attempt: 0,
    unavailableStreak: 0,
    execErrorStreak: 0
  })
}
