import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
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
import { checkClaudeTarget, claudeTargetEnv, prepareClaudeTarget } from './claude-launch-account'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'

export function claudeChatAccount(record: AgentSessionRecord) {
  if (record.provider !== 'claude' || !routes.manualAccountMovesEnabled('claude')) {
    return
  }
  const router = getClaudeProfileRouter()
  const pick = router?.hostSelection().hostPick
  if (!router || !pick?.keep || pick.by !== 'person' || !record.providerHandleChain.length) {
    return
  }
  const route = routes.structuredAgentAccountRoute(record, {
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
  })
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

export async function claudeChatSidecar(record: AgentSessionRecord, env: Record<string, string>) {
  const chat = claudeChatAccount(record)
  if (!chat || chat.selected || !(await claudeUsesHostCredentials(chat.home(), env))) {
    return
  }
  if (chat.reason) {
    throw claudeProfileMissing()
  }
  const { accountId, router } = chat
  const home = chat.home()
  const recipe: ClaudeAccountRecipe =
    accountId === null || home === router.systemDefaultHome()
      ? { route: 'system', home, configDir: router.userConfigDir() ?? null }
      : { route: 'managed', accountId, home }
  if (recipe.route === 'managed') {
    await router.prepareAccount(recipe.accountId, 'launch')
  }
  await checkClaudeTarget(chat, router, recipe)
  return { home, env: claudeTargetEnv(env, recipe) }
}

export function keptStartFailure(
  record: AgentSessionRecord | null | undefined,
  result: Extract<StructuredAgentSessionResumeOutcome, { ok: false }>,
  error: unknown,
  fence?: AgentSessionRecord['accountHome']
) {
  if (record?.provider !== 'claude' || !routes.manualAccountMovesEnabled('claude')) {
    return
  }
  const chat = claudeChatAccount(record)
  if (!fence && result.accountFenced && error instanceof errors.AgentSessionPreSpawnError) {
    result.retry = true
  }
  const reason = result.failure?.kind ?? result.refusal.details?.reason
  if (!chat || chat.accountId === null || chat.selected) {
    return
  }
  if (reason === 'claudeAccountFolderMissing' || reason === 'notSignedIn') {
    const problem = reason === 'notSignedIn' ? 'signed_out' : (chat.reason ?? 'cannot_check')
    result.failure = agentSessionFailureFact(
      problem === 'signed_out' ? 'notSignedIn' : 'launchPreparationFailed',
      { keptAccount: problem, account: 'managed', detail: result.diagnostic }
    )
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
