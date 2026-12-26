import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  claudeStateFileAsync,
  isClaudeFolderLoggedOut
} from '../../../claude-accounts/sign-in/claude-account-folder'
import { join } from 'node:path'
import { isPathMissing } from '../../../filesystem/known-sibling-mount-proof'
import { withoutInheritedClaudeConfigDir } from './claude-config-dir-pin'
import { claudeProfileMissing } from '../../../claude-accounts/profiles/routing/claude-profile-launch-errors'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionResumeOutcome } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-agent-start'
import type { StructuredAgentLaunchBasis } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { claudeUsesHostCredentials } from './claude-structured-acquisition-launch'
import type { ClaudeCliFlagSupport } from '../../cli-capabilities/claude-cli-flag-support'
import { claudeChildEnv, type ClaudeChildEnvSources } from './claude-structured-child-env'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import * as routes from '../../../runtime/agent-session/launch/structured-agent-account-route'
import * as errors from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { claudeTargetEnv, prepareClaudeTarget } from './claude-launch-account'

type Resume = AgentSessionRecord | { terminalOwner: string | null }
export function claudeChatAccount(record: Resume) {
  const terminal = 'terminalOwner' in record
  if (!terminal && (record.provider !== 'claude' || !record.providerHandleChain.length)) {
    return
  }
  const router = routes.manualAccountMovesEnabled('claude') && getClaudeProfileRouter()
  const pick = router && router.hostSelection().hostPick
  if (!router || !pick || !pick.keep || pick.by !== 'person') {
    return
  }
  const facts: Parameters<typeof routes.routeKnownAccount>[0] = {
    provider: 'claude',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    hostCredentials: true,
    live: false,
    selectedId: pick.id,
    hostPick: pick,
    autoSwitch: false,
    availability: {
      get(id) {
        const row = id === null ? null : router.savedAccount(id)
        if (row === undefined || row?.managedAuthRuntime === 'wsl') {
          return 'removed'
        }
        return row?.signedOutAt === undefined ? 'available' : 'unavailable'
      }
    }
  }
  const route = terminal
    ? routes.routeKnownAccount(facts, record.terminalOwner)
    : routes.structuredAgentAccountRoute(record, facts)
  if (!('accountId' in route) || route.accountId === undefined) {
    return
  }
  const { accountId } = route
  const reason = route.kind === 'unavailable' ? route.reason : undefined
  const current = () => {
    const next = getClaudeProfileRouter() === router && router.hostSelection().hostPick
    return !!next && next.id === pick.id && next.by === 'person' && !!next.keep
  }
  const home = () =>
    accountId === null || router.coveredBySystemDefault(accountId)
      ? router.systemDefaultHome()
      : router.accountHome(accountId)
  return { accountId, current, home, reason, selected: pick.id === accountId, router }
}
export type ClaudeChatAccount = NonNullable<ReturnType<typeof claudeChatAccount>>

export async function claudeChatSidecar(
  record: Resume,
  env: Record<string, string>,
  /** Pins the selected account too, for a start a person chose it for. */
  chosen = false
) {
  const chat = claudeChatAccount(record)
  if (!chat || (chat.selected && !chosen) || !(await claudeUsesHostCredentials(chat.home(), env))) {
    return
  }
  if (chat.reason) {
    throw claudeProfileMissing()
  }
  const basis = { record: 'terminalOwner' in record ? undefined : record, targetAccount: chat }
  const sources = { inheritedEnv: {}, overlay: undefined }
  const recipe = await prepareClaudeTarget(chat.router, basis, sources, false, false)
  return recipe && { home: recipe.home, env: claudeTargetEnv(env, recipe) }
}

/** Whether this account's login is proven gone. A key, an override or half a login is no proof. */
export async function claudeSignedOut(
  router: ClaudeChatAccount['router'],
  accountId: string | null
): Promise<boolean> {
  if (accountId === null || router.coveredBySystemDefault(accountId)) {
    return false
  }
  const home = router.accountHome(accountId)
  return (
    (await isClaudeFolderLoggedOut(await claudeStateFileAsync(home, router.userHome))) &&
    (await isPathMissing(join(home, '.credentials.json'))) &&
    claudeUsesHostCredentials(home, withoutInheritedClaudeConfigDir(process.env))
  )
}

/** The account a chat's last start found signed out, until one works or the app restarts. */
export const failedLogins = new Map<string, { accountId: string | null; at: number }>()

export async function keptStartFailure(
  record: AgentSessionRecord | null | undefined,
  result: Extract<StructuredAgentSessionResumeOutcome, { ok: false }>,
  error: unknown,
  fence?: AgentSessionRecord['accountHome'],
  startedFor?: string,
  bound?: { messageId: string; targetAccount?: { accountId: string | null } }
) {
  if (record?.provider !== 'claude' || !routes.manualAccountMovesEnabled('claude')) {
    return
  }
  const chat = claudeChatAccount(record)
  // Only a start bound to the selected account gets past a removed one; its own sign-out stays as it is.
  const removed = chat?.reason === 'removed'
  const early = !removed && !fence && error instanceof errors.AgentSessionPreSpawnError
  if (early && result.accountFenced) {
    result.retry = true
  }
  const reason = result.failure?.kind ?? result.refusal.details?.reason
  if (!chat) {
    return
  }
  const missing = reason === 'claudeAccountFolderMissing'
  const { accountId } = (bound?.messageId === startedFor && bound?.targetAccount) || chat
  const signedOut =
    reason === 'notSignedIn' || (missing && (await claudeSignedOut(chat.router, accountId)))
  if (signedOut) {
    failedLogins.set(record.sessionId, { accountId, at: Date.now() })
  }
  if (chat.accountId === null || chat.selected) {
    return
  }
  const gone = missing || (removed && result.accountFenced)
  if (gone || (!removed && reason === 'notSignedIn')) {
    const problem = chat.reason ?? (signedOut ? 'signed_out' : 'cannot_check')
    // Older clients offer the selected account for every notSignedIn row.
    result.failure = agentSessionFailureFact('launchPreparationFailed', {
      keptAccount: problem,
      account: 'managed',
      detail: result.diagnostic
    })
  }
}

export async function chatLaunchAccount(
  basis: StructuredAgentLaunchBasis,
  sources: ClaudeChildEnvSources,
  cwd: string,
  flags: Pick<ClaudeCliFlagSupport, 'check'> | undefined,
  kept: boolean,
  desktop: boolean
) {
  const chat = basis.resumeAccount
  let resumeAccount: ClaudeChatAccount | undefined
  if (chat && !kept && !desktop && !sources.configuredProgram) {
    const env = claudeChildEnv(sources, undefined, { runtimeOnPath: false })
    const control = { option: 'get_settings', firstVersion: '2.1.69' }
    const { command, prefixArgs } = sources
    if (
      (await claudeUsesHostCredentials(chat.home(), env)) &&
      (await flags?.check(control, { command, prefixArgs, cwd, env })) !== 'unsupported'
    ) {
      if (!chat.current()) {
        throw errors.launchAccountFencedError()
      }
      if (chat.reason && !chat.selected) {
        throw claudeProfileMissing()
      }
      resumeAccount = chat
    }
  }
  const targetAccount = basis.targetAccount ?? (resumeAccount?.selected ? undefined : resumeAccount)
  const request = resumeAccount ? { ...basis, targetAccount } : basis
  const bound = await prepareClaudeTarget(getClaudeProfileRouter(), request, sources, kept, desktop)
  return { resumeAccount, bound }
}
