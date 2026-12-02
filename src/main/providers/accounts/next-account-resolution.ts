import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  nextAccountInOrder,
  subscriptionSpentUntil,
  type AccountRecoveryCandidate,
  type NextAccountInOrder
} from '../../../shared/agent-accounts/next-account-in-order'
import { getManagedAccountDisplayName } from '../../../shared/agent-accounts/managed-account-display-names'
import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { AgentSessionUsageLimit } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionAccountHomePath } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeLaunchDestinationHome } from '../../claude/structured/launch/claude-launch-destination-home'
import { isSameClaudeLogin } from '../../claude-accounts/sign-in/claude-account-folder'
import { CodexManagedHomePath } from '../../codex-accounts/managed-homes/codex-managed-home-path'
import { CodexAccountIdentity } from '../../codex-accounts/credentials/codex-account-identity'
import { codexDatedRolloutRelativePath } from '../../codex/history/resume/codex-session-resume-home'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'

export type AccountRecoveryRead = {
  record: AgentSessionRecord
  cut: AgentSessionUsageLimit
  launchEnv: NodeJS.ProcessEnv
  transcriptPath?: string
}

const codexHomes = new CodexManagedHomePath()
const codexIdentity = new CodexAccountIdentity((home, accountId) => {
  if (!accountId) {
    throw new Error('Missing Codex account ID')
  }
  return codexHomes.assertHostOwnership(home, accountId)
})

async function canonicalPath(path: string): Promise<string | null> {
  return realpath(path).then(normalizeRuntimePathForComparison, () => null)
}

export async function resolveNextAccount(
  { record, cut, launchEnv, transcriptPath }: AccountRecoveryRead,
  deps: {
    settings: () => Partial<
      Pick<
        GlobalSettings,
        | 'claudeManagedAccounts'
        | 'codexManagedAccounts'
        | 'providerAccountOrder'
        | 'managedAccountDisplayNames'
      >
    >
    rateLimits: Pick<RateLimitService, 'cachedAccountUsage'> | null
    now: number
  }
): Promise<NextAccountInOrder | undefined> {
  const provider = record.provider
  if (provider !== 'claude' && provider !== 'codex') {
    return undefined
  }
  const settings = deps.settings()
  const router = provider === 'claude' ? getClaudeProfileRouter() : undefined
  const roster =
    (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ?? []
  if (!roster.length) {
    return { kind: 'none' }
  }
  if (record.location.wslDistro !== null || (provider === 'claude' && !router)) {
    return { kind: 'blocked' }
  }
  const sourceHome = agentSessionAccountHomePath(record.accountHome)
  if (!sourceHome) {
    return undefined
  }
  const [currentHome, sourceProjects, codexRollout] = await Promise.all([
    canonicalPath(sourceHome),
    router && transcriptPath ? canonicalPath(join(sourceHome, 'projects')) : null,
    provider === 'codex' && transcriptPath ? realpath(transcriptPath).catch(() => null) : null
  ])
  const codexCanResume = Boolean(
    codexRollout &&
    codexDatedRolloutRelativePath(resolve(codexRollout, '../../../..'), codexRollout)
  )
  const observations = deps.rateLimits?.cachedAccountUsage(provider)
  const modelWindow =
    cut.window === 'weeklyModel' && /^(?:claude-)?fable(?:-|$)/i.test(record.options?.model ?? '')
      ? 'fableWeekly'
      : undefined
  const accounts: AccountRecoveryCandidate[] = []
  let current: Parameters<typeof nextAccountInOrder>[0]['current'] = {
    spentUntil:
      cut.resetsAt === undefined ? null : cut.resetsAt > deps.now ? cut.resetsAt : undefined
  }
  for (const account of roster) {
    const runtime =
      'managedAuthPath' in account ? account.managedAuthRuntime : account.managedHomeRuntime
    const label =
      getManagedAccountDisplayName(settings.managedAccountDisplayNames, provider, account.id) ??
      account.email
    if (runtime === 'wsl') {
      // Never probe a different runtime's home from the execution host.
      accounts.push({ id: account.id, label, signedIn: true, canOpen: false })
      continue
    }
    const slot = { accountId: account.id, runtime: 'host' as const, wslDistro: null }
    let reading = observations ? getObservedAccountUsage(observations, slot) : null
    let home: string
    let signedIn: boolean
    if ('managedAuthPath' in account && router) {
      const login = router.accountLogin(account.id)
      const preparation = router.accountUsagePreparation(account.id)
      home = claudeLaunchDestinationHome(preparation, launchEnv, router.systemDefaultHome())
      signedIn = login ? isSameClaudeLogin(login, account) : preparation.provenance === 'system'
      if (preparation.provenance === 'system' && observations) {
        reading = getObservedAccountUsage(observations, { ...slot, accountId: null })
      }
    } else if ('managedHomePath' in account) {
      home = account.managedHomePath
      const login = await codexIdentity.readFromHome(home, account.id).catch(() => null)
      signedIn = account.providerAccountId
        ? login?.providerAccountId === account.providerAccountId
        : login?.email?.toLowerCase() === account.email.toLowerCase()
    } else {
      continue
    }
    const fresh = reading && deps.now - reading.updatedAt <= STALE_THRESHOLD_MS ? reading : null
    const spentUntil = subscriptionSpentUntil(fresh, modelWindow, deps.now)
    const sameHome =
      normalizeRuntimePathForComparison(home) === normalizeRuntimePathForComparison(sourceHome) ||
      (currentHome !== null && currentHome === (await canonicalPath(home)))
    if (sameHome) {
      current = { ...current, id: account.id, label: current.label ?? label }
      if (current.spentUntil === undefined) {
        current.spentUntil = spentUntil
      }
      continue
    }
    const failure = fresh?.usageMetadata?.failureKind
    signedIn &&= failure !== 'missing-credentials' && failure !== 'stale-token'
    const canOpen =
      signedIn &&
      (router
        ? sourceProjects !== null &&
          sourceProjects === (await canonicalPath(join(home, 'projects')))
        : codexCanResume)
    accounts.push({ id: account.id, label, signedIn, canOpen, spentUntil })
  }
  if (deps.settings() !== settings) {
    return undefined
  }
  return nextAccountInOrder({ order: settings.providerAccountOrder?.[provider], accounts, current })
}
