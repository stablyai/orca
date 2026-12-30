import type { PairedRuntimeConnection } from '#shared/remote-runtime/pairing/paired-runtime-connection'
import { classifyRuntimeEnvironmentHost } from '#shared/remote-runtime/host-catalog/runtime-environment-host-kind'
import {
  HOST_WSL_RECONNECT_CAPABILITY,
  WSL_HOST_RECONNECT_METHOD
} from '#shared/remote-runtime/wsl-hosts/wsl-host-reconnect-request'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { sendRequest } from '../connection/transport'
import { RuntimeNeverConnectedError } from '../connection/types'
import { desktopWithCapability } from './desktop-with-capability'
import { resolveEnvironment } from './environments'
import { resolveRemoteConnection } from './runtime-remote-pairing'

/** The desktop answers within its own 20 s connect wait; past this it is stuck. */
const RECONNECT_ANSWER_TIMEOUT_MS = 30_000

/**
 * Sends to a saved server. A WSL host whose bridge is down refuses the dial, and only the desktop
 * can bring it back, so ask it once and dial again, all within the command's own timeout. Only a
 * dial that never connected is repeated: the command cannot have run.
 */
export async function sendReconnectingWslHost<TResult>(
  command: {
    userDataPath: string
    environmentSelector: string
    timeoutMs: number
    signal?: AbortSignal
  },
  /** `reloaded` is the host's saved pairing after the reconnect, which may have changed it. */
  send: (timeoutMs: number, reloaded?: PairedRuntimeConnection) => Promise<TResult>
): Promise<TResult> {
  const { userDataPath, environmentSelector, timeoutMs, signal } = command
  const startedAt = performance.now()
  const timeLeft = (): number => Math.floor(timeoutMs - (performance.now() - startedAt))
  try {
    return await send(timeoutMs)
  } catch (error) {
    if (!(error instanceof RuntimeNeverConnectedError) || signal?.aborted) {
      throw error
    }
    const reconnected = await askDesktopToReconnect(userDataPath, environmentSelector, timeLeft)
    signal?.throwIfAborted()
    const reloaded = reconnected
      ? await resolveRemoteConnection(userDataPath, null, environmentSelector)
      : null
    const left = timeLeft()
    if (!reloaded || left <= 0) {
      throw error
    }
    return await send(left, reloaded)
  }
}

async function askDesktopToReconnect(
  userDataPath: string,
  environmentSelector: string,
  timeLeft: () => number
): Promise<boolean> {
  try {
    const environment = await resolveEnvironment(userDataPath, environmentSelector)
    if (classifyRuntimeEnvironmentHost(environment).kind !== 'wsl' || timeLeft() <= 0) {
      return false
    }
    const desktop = await desktopWithCapability(
      userDataPath,
      HOST_WSL_RECONNECT_CAPABILITY,
      timeLeft()
    )
    if (!desktop || timeLeft() <= 0) {
      return false
    }
    const answer = await sendRequest<RpcResultByMethod[typeof WSL_HOST_RECONNECT_METHOD]>(
      desktop,
      WSL_HOST_RECONNECT_METHOD,
      { environmentId: environment.id },
      Math.min(timeLeft(), RECONNECT_ANSWER_TIMEOUT_MS)
    )
    return answer.ok && answer.result.reconnected
  } catch {
    // The command's own dial error says what is wrong.
    return false
  }
}
