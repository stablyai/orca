import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  isOrcaAccountApprovalPrompt,
  isOrcaCloudSignInPage,
  type OrcaAccountApprovalPrompt,
  type OrcaAccountSignInStatus
} from '../../../shared/orca-account-server-sign-in'
import { errorMessage } from '../../../shared/errors/error-message'
import { translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store'
import { openSystemHttpLinkReportingOutcome } from './browser/navigation/http-link-routing'
import { botHostTarget } from './bot-hosts'

const TERMINAL_WAIT_ERROR_CODES = new Set([
  'runtime_idle_stopped',
  'remote_runtime_unavailable',
  'runtime_environment_not_found',
  'forbidden',
  'invalid_params',
  'unauthorized'
])

const WAIT_TIMEOUT_MS = 60_000
const BASE_WAIT_RETRY_MS = 2_000
const MAX_WAIT_FAILURES = 3
// Local elapsed ceiling for following a sign-in flow; avoids comparing against remote host clocks.
export const MAX_SIGN_IN_FOLLOW_MS = 15 * 60_000

export type OpenApprovalPageResult = { ok: true } | { ok: false; error: string | null }

/** Only Orca Cloud's own page may open in this computer's default browser for a remote host. */
export function validateBotHostApprovalUrl(
  url: string,
  configuredSignInOrigin: string | null | undefined = useAppStore.getState().orcaProfileAuthStatus
    ?.signInOrigin
): OpenApprovalPageResult {
  if (!isOrcaCloudSignInPage(url, configuredSignInOrigin)) {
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

async function loadConfiguredSignInOrigin(): Promise<string | undefined> {
  const loaded = useAppStore.getState().orcaProfileAuthStatus
  if (loaded) {
    return loaded.signInOrigin
  }
  const authStatus = await window.api?.orcaProfiles?.authStatus?.().catch(() => null)
  if (authStatus) {
    useAppStore.setState({ orcaProfileAuthStatus: authStatus, orcaProfileAuthStatusError: null })
    return authStatus.signInOrigin
  }
  return undefined
}

/** Opens a host's approve-in-browser URL in this computer's default browser after validating its origin. */
export async function openBotHostApprovalPage(url: string): Promise<OpenApprovalPageResult> {
  const check = validateBotHostApprovalUrl(url, await loadConfiguredSignInOrigin())
  if (!check.ok) {
    return check
  }
  const opened = await openSystemHttpLinkReportingOutcome(url)
  return opened
    ? { ok: true }
    : {
        ok: false,
        error: translate(
          'bots.host.signIn.openBrowserFailed',
          'Couldn’t open your browser. Try again.'
        )
      }
}

/** Validates a waiting approval URL on every revision, and opens the browser on the first. */
export async function ensureBotHostApprovalPrompt(
  url: string,
  opened: boolean
): Promise<OpenApprovalPageResult> {
  const check = validateBotHostApprovalUrl(url, await loadConfiguredSignInOrigin())
  return !check.ok || opened ? check : await openBotHostApprovalPage(url)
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
export async function resolveWaitingSignInPrompt(
  hostId: ExecutionHostId,
  flow: OrcaAccountSignInStatus,
  opened: boolean,
  lastPrompt: OrcaAccountApprovalPrompt | null
): Promise<WaitingPromptAction> {
  if (flow.phase !== 'waiting' || !flow.prompt) {
    return { kind: 'ignore' }
  }
  if (!isOrcaAccountApprovalPrompt(flow.prompt)) {
    return { kind: 'fail', error: botHostUpdateRequiredError(hostId) }
  }
  const result = await ensureBotHostApprovalPrompt(flow.prompt.verificationUrl, opened)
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
  if (
    isMethodMissing(error, HOSTS_BEFORE.v1_4_265) ||
    (error instanceof RuntimeRpcCallError && TERMINAL_WAIT_ERROR_CODES.has(error.code))
  ) {
    return true
  }
  const message = errorMessage(error)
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

/** Waits for one sign-in revision with bounded retries, local deadline, and `wake: false`. */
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
      // Never wake an idle-stopped WSL host just to poll an abandoned sign-in flow.
      const next = await callRuntimeRpc(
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
        return { ok: false, error: errorMessage(error) }
      }
      await new Promise((resolve) => setTimeout(resolve, retryMs))
    }
  }
  return { ok: 'stopped' }
}
