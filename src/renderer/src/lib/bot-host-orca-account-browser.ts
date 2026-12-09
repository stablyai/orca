import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { isOrcaCloudSignInPage } from '../../../shared/orca-account-server-sign-in'
import {
  isWslHostRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { openBotHostPageOrSay } from './bot-host-page'
import type { BotRef } from './bot-hosts'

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
    void window.api.shell.openUrl(url).catch(() => undefined)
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
