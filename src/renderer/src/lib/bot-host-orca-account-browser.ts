import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  isOrcaAccountApprovalPrompt,
  isOrcaCloudSignInPage,
  type OrcaAccountApprovalPrompt,
  type OrcaAccountSignInStatus
} from '../../../shared/orca-account-server-sign-in'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store'
import { openBotHostPage, openBotHostPageOrSay } from './bot-host-page'
import { botHostTarget, type BotRef } from './bot-hosts'

const TERMINAL_WAIT_ERROR_CODES = new Set([
  'runtime_idle_stopped',
  'remote_runtime_unavailable',
  'runtime_environment_not_found',
  'method_not_found',
  'forbidden',
  'invalid_params',
  'unauthorized'
])

const WAIT_TIMEOUT_MS = 60_000
const BASE_WAIT_RETRY_MS = 2_000
const MAX_WAIT_FAILURES = 3
// Local elapsed ceiling for following a sign-in flow; avoids comparing against remote host clocks.
export const MAX_SIGN_IN_FOLLOW_MS = 15 * 60_000

function matchesManagedWslHost(
  runtimeEnvironments: readonly PublicKnownRuntimeEnvironment[],
  hostId: ExecutionHostId
): boolean {
  const parsed = parseRoutableExecutionHostId(hostId)
  if (parsed?.kind !== 'runtime') {
    return false
  }
  return runtimeEnvironments.some(
    (env) => env.id === parsed.environmentId && isWslHostRuntimeEnvironment(env)
  )
}

/** Whether `hostId` is a managed WSL host on this Windows machine (shares this computer's browser). */
export function isManagedWslExecutionHost(hostId: ExecutionHostId): boolean {
  return matchesManagedWslHost(useAppStore.getState().runtimeEnvironments, hostId)
}

/** Reactive equivalent of `isManagedWslExecutionHost`, so UI copy and page routing always agree. */
export function useIsManagedWslExecutionHost(hostId: ExecutionHostId): boolean {
  return useAppStore((state) => matchesManagedWslHost(state.runtimeEnvironments, hostId))
}

export type OpenApprovalPageResult = { ok: true } | { ok: false; error: string | null }

/** Only Orca Cloud's own page may open in the Windows default browser for a managed WSL host. */
export function validateManagedWslApprovalUrl(url: string): OpenApprovalPageResult {
  if (!isOrcaCloudSignInPage(url)) {
    return {
      ok: false,
      error: translate(
        'bots.host.signIn.otherSite',
        'The server sent a sign-in link for another site, so it wasn’t opened.'
      )
    }
  }
  return { ok: true }
}

/** Validates a host-supplied approval URL before showing or opening it. */
export function validateBotHostApprovalUrl(
  hostId: ExecutionHostId,
  url: string
): OpenApprovalPageResult {
  return isManagedWslExecutionHost(hostId) ? validateManagedWslApprovalUrl(url) : { ok: true }
}

/** Opens a host's approve-in-browser URL: Windows browser for managed WSL hosts, host browser otherwise. */
export function openBotHostApprovalPage(
  hostId: ExecutionHostId,
  url: string,
  bot: BotRef | undefined
): OpenApprovalPageResult {
  if (isManagedWslExecutionHost(hostId)) {
    const check = validateManagedWslApprovalUrl(url)
    if (!check.ok) {
      return check
    }
    openBotHostPage(LOCAL_EXECUTION_HOST_ID, url, { local: 'system' })
    return { ok: true }
  }
  // Only the server's own session: this computer's browser has this computer's logins.
  return openBotHostPageOrSay(hostId, url, { bot, local: 'system' }) === 'unrouted'
    ? { ok: false, error: null }
    : { ok: true }
}

/** Validates a waiting approval URL on every revision, and opens the browser on the first. */
export function ensureBotHostApprovalPrompt(
  hostId: ExecutionHostId,
  url: string,
  bot: BotRef | undefined,
  opened: boolean
): OpenApprovalPageResult {
  const check = validateBotHostApprovalUrl(hostId, url)
  return !check.ok || opened ? check : openBotHostApprovalPage(hostId, url, bot)
}

/** Message shown when a host returns a sign-in prompt older than approve-in-browser. */
export function botHostUpdateRequiredError(hostId: ExecutionHostId): string {
  const host = selectExecutionHostDisplayLabel(useAppStore.getState(), hostId)
  return translate(
    'bots.host.signIn.updateFirst',
    'Update Orca on {{host}}, then sign it in from here.',
    { host }
  )
}

export type WaitingPromptAction =
  | { kind: 'ignore' }
  | { kind: 'fail'; error: string | null }
  | { kind: 'show'; prompt: OrcaAccountApprovalPrompt }

/** Validates a waiting sign-in prompt, opens the browser on the first prompt, and dedupes unchanged repeats. */
export function resolveWaitingSignInPrompt(
  hostId: ExecutionHostId,
  flow: OrcaAccountSignInStatus,
  bot: BotRef | undefined,
  opened: boolean,
  lastPrompt: OrcaAccountApprovalPrompt | null
): WaitingPromptAction {
  if (flow.phase !== 'waiting' || !flow.prompt) {
    return { kind: 'ignore' }
  }
  if (!isOrcaAccountApprovalPrompt(flow.prompt)) {
    return { kind: 'fail', error: botHostUpdateRequiredError(hostId) }
  }
  const result = ensureBotHostApprovalPrompt(hostId, flow.prompt.verificationUrl, bot, opened)
  if (!result.ok) {
    return { kind: 'fail', error: result.error }
  }
  const unchanged =
    lastPrompt?.userCode === flow.prompt.userCode &&
    lastPrompt.verificationUrl === flow.prompt.verificationUrl
  return unchanged ? { kind: 'ignore' } : { kind: 'show', prompt: flow.prompt }
}

/** Whether a sign-in wait failure is permanent (host stopped, disconnected, or flow gone). */
export function isTerminalSignInWaitError(error: unknown): boolean {
  if (error instanceof RuntimeRpcCallError && TERMINAL_WAIT_ERROR_CODES.has(error.code)) {
    return true
  }
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('no longer active')
}

/** Bounded exponential backoff for transient `orcaAccount.signIn.wait` errors; null stops retrying. */
export function signInWaitRetryDelayMs(consecutiveFailures: number): number | null {
  return consecutiveFailures > MAX_WAIT_FAILURES
    ? null
    : BASE_WAIT_RETRY_MS * 2 ** (consecutiveFailures - 1)
}

export type WaitSignInStepResult =
  | { ok: true; flow: OrcaAccountSignInStatus }
  | { ok: false; error: string }
  | { ok: 'expired' }
  | { ok: 'stopped' }

/** Waits for one sign-in revision with bounded retries, local deadline, and `wake: false` (E9). */
export async function waitBotHostSignInStep(
  hostId: ExecutionHostId,
  flow: OrcaAccountSignInStatus,
  isCurrent: () => boolean,
  deadlineMs: number
): Promise<WaitSignInStepResult> {
  for (let failures = 0; isCurrent();) {
    if (Date.now() >= deadlineMs) {
      return { ok: 'expired' }
    }
    try {
      // Never wake an idle-stopped WSL host just to poll an abandoned sign-in flow (E9).
      const next = await callRuntimeRpc<OrcaAccountSignInStatus>(
        botHostTarget(hostId),
        'orcaAccount.signIn.wait',
        { flowId: flow.flowId, afterRevision: flow.revision },
        { timeoutMs: WAIT_TIMEOUT_MS, wake: false }
      )
      return isCurrent() ? { ok: true, flow: next } : { ok: 'stopped' }
    } catch (error) {
      if (!isCurrent()) {
        return { ok: 'stopped' }
      }
      const retryMs = isTerminalSignInWaitError(error) ? null : signInWaitRetryDelayMs(++failures)
      if (retryMs === null || Date.now() + retryMs >= deadlineMs) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
      await new Promise((resolve) => setTimeout(resolve, retryMs))
    }
  }
  return { ok: 'stopped' }
}
