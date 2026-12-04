import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchHistory,
  type AutomaticAccountSwitchProvider
} from '../../../shared/settings/host-owned-settings'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { readAgyConversationBackend } from '../../antigravity/agy-conversation-backend'
import { antigravityChatSignIn } from '../../antigravity/antigravity-chat-account'
import {
  antigravitySignInHoldsNativeLogin,
  reserveAntigravityAutomaticLoginWrite
} from '../../antigravity/antigravity-chat-sign-in'
import { savedChatAuthIsPersonal } from '../../antigravity/antigravity-chat-route'
import { ANTIGRAVITY_TRANSCRIPT_IMPORT } from '../../antigravity/antigravity-transcript-import'
import {
  antigravityQuotaSource,
  type AntigravityQuotaEvidence,
  type AntigravityQuotaLaunch
} from '../../antigravity/antigravity-quota-evidence'
import { getAntigravityAccountService } from '../../antigravity/native-account-host'
import { AntigravitySelectionSuperseded } from '../../antigravity/native-account-selection-commit'
import {
  usageLimitCutLaunch,
  sameAccountHome
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { ownsAntigravityQuotaCredential } from '../../rate-limits/providers/antigravity/antigravity-usage-credential-gate'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import {
  agySignsInWithPersonalGoogle,
  antigravityHostAccountHome
} from '../../antigravity/antigravity-host-acp'
import { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { hostShellEnvironmentRevision } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import type {
  AccountSwitchSettings,
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchRequest
} from './automatic-account-switch'
export type HostAutomaticAccountSwitchRequest = Omit<AutomaticAccountSwitchRequest, 'provider'> & {
  provider: AutomaticAccountSwitchProvider
  hostId: string
  agyQuotaLaunch?: (cut: AutomaticAccountSwitchCut) => AntigravityQuotaLaunch | undefined
}
export type AutomaticAccountSwitchResult = AutomaticAccountSwitchCut & { movedTo?: string }
type History = AutomaticAccountSwitchHistory['antigravity']
type Runtime = Parameters<typeof applyAntigravityAccountSelection>[0]
const unavailable = new WeakMap<ProviderRateLimits, { until: number; version: number }>()
const missingTranscriptUntil = new WeakMap<AutomaticAccountSwitchCut['record'], number>()
export async function switchAntigravityAfterLimit(
  input: HostAutomaticAccountSwitchRequest,
  deps: {
    runtime: Runtime
    rateLimits: Pick<
      RateLimitService,
      'readAntigravityQuotaEvidence' | 'antigravityAutomaticReading'
    > &
      Partial<Pick<RateLimitService, 'antigravitySwitchEvidenceVersion'>>
    settings: () => AccountSwitchSettings
    saveHistory: (history: History) => void
    flushHistory: () => Promise<void>
    launchEnvironment: (settings: AccountSwitchSettings) => Promise<NodeJS.ProcessEnv>
    now: () => number
    service?: Awaited<ReturnType<typeof getAntigravityAccountService>>
  }
): Promise<AutomaticAccountSwitchResult | undefined> {
  let settings = deps.settings()
  const after = automaticAccountSwitchAfter(settings, 'antigravity')
  const now = deps.now()
  if (after >= now) {
    return undefined
  }
  const reading = deps.rateLimits.antigravityAutomaticReading()
  const failed = reading && unavailable.get(reading)
  const version = deps.rateLimits.antigravitySwitchEvidenceVersion?.() ?? 0
  if (
    !reading ||
    (failed && failed.version === version && failed.until > now) ||
    !savedChatAuthIsPersonal(settings.antigravityChatAuth) ||
    antigravitySignInHoldsNativeLogin()
  ) {
    return undefined
  }
  const service = deps.service ?? (await getAntigravityAccountService({ runtime: 'host' }))
  if (!(await service.automaticSelectionReady()) || deps.settings() !== settings) {
    return undefined
  }
  const previous = settings.automaticAccountSwitchHistory?.antigravity
  const signIn = antigravityChatSignIn.get().revision
  const environmentRevision = hostShellEnvironmentRevision()
  for (const trigger of input.cuts) {
    const { record, cut, home } = trigger
    const launch =
      (missingTranscriptUntil.get(record) ?? 0) > now ? undefined : input.agyQuotaLaunch?.(trigger)
    if (!launch || cut.chain !== 0 || cut.turnEndedAt <= after || !input.isCurrent(trigger)) {
      continue
    }
    const quota = { hostId: input.hostId, record, cut, launch }
    const source = antigravityQuotaSource(quota, reading, now)
    const handle = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
    const resumable = handle?.agent === 'antigravity' && handle.transport === 'acp'
    const backend = resumable ? readAgyConversationBackend(handle.resumeCursor) : undefined
    if (
      !source ||
      !resumable ||
      backend?.auth !== 'agy-login' ||
      backend.model !== launch.modelId ||
      !sameAccountHome(home, record.accountHome)
    ) {
      continue
    }
    const current = () =>
      settings.experimentalAccountSwitching === true &&
      deps.settings() === settings &&
      deps.rateLimits.antigravityAutomaticReading() === reading &&
      antigravityChatSignIn.get().revision === signIn &&
      hostShellEnvironmentRevision() === environmentRevision &&
      input.isCurrent(trigger) &&
      input.agyQuotaLaunch?.(trigger)?.modelId === launch.modelId &&
      antigravityQuotaSource(quota, reading, deps.now()) === source
    const env = await deps.launchEnvironment(settings)
    if (!current()) {
      return undefined
    }
    const homePath = resolveAntigravityHostHome(env, process.platform)
    const store = ANTIGRAVITY_TRANSCRIPT_IMPORT.conversationStore({
      accountHome: home,
      launchEnv: env
    })
    const transcript =
      store &&
      ownsAntigravityQuotaCredential(env, homePath) &&
      sameAccountHome(home, antigravityHostAccountHome(homePath))
        ? await ANTIGRAVITY_TRANSCRIPT_IMPORT.findTranscript({
            providerSessionId: handle.nativeId,
            store,
            launchEnv: env,
            workspaceCwd: ''
          })
        : null
    if (!transcript || !current()) {
      if (!transcript) {
        missingTranscriptUntil.set(record, now + 60_000)
      }
      return undefined
    }
    const evidence = await deps.rateLimits.readAntigravityQuotaEvidence(quota)
    const advances =
      previous?.advances.filter(({ spentUntil }) => spentUntil === null || spentUntil > now) ?? []
    const holds = new Map(advances.map(({ accountId, spentUntil }) => [accountId, spentUntil]))
    const choose = ({ candidates }: AntigravityQuotaEvidence, time = deps.now()) =>
      candidates.find(({ accountId, validUntil }) => validUntil > time && !holds.has(accountId))
    const candidate = evidence?.accountId === source ? choose(evidence) : undefined
    if (!candidate || !current()) {
      if (!candidate) {
        unavailable.set(reading, { version, until: now + 15_000 })
      }
      return undefined
    }
    const affected = input.cuts.filter(
      (other) =>
        other.cut.turnEndedAt <= now &&
        input.isCurrent(other) &&
        usageLimitCutLaunch(other.record.launchedAccount, other.cut.fence).accountId === source
    )
    const through = Math.max(cut.turnEndedAt, ...affected.map(({ cut }) => cut.turnEndedAt))
    const resetsAt = Math.max(cut.resetsAt ?? 0, ...affected.map(({ cut }) => cut.resetsAt ?? 0))
    return input.commitAtCut(trigger, async () => {
      if (!current()) {
        return undefined
      }
      let recorded: History
      let releaseWrite: (() => void) | undefined
      try {
        const selected = await applyAntigravityAccountSelection(
          deps.runtime,
          service,
          { target: { runtime: 'host', wslDistro: null }, accountId: candidate.accountId },
          {
            source,
            reading,
            prepare: async (latest) => {
              const destination = choose(latest)
              if (!current() || destination?.accountId !== candidate.accountId) {
                return undefined
              }
              recorded = {
                ...previous,
                through,
                advances: [
                  ...advances.filter(({ accountId }) => accountId !== source),
                  {
                    accountId: source,
                    spentUntil: Math.max(latest.spentUntil, resetsAt, holds.get(source) ?? 0),
                    exhaustedAt: reading.updatedAt
                  }
                ]
              }
              deps.saveHistory(recorded)
              settings = deps.settings()
              await deps.flushHistory()
              const personal = await agySignsInWithPersonalGoogle(homePath)
              return () => {
                const time = deps.now()
                if (
                  !personal ||
                  !current() ||
                  time >= Math.min(latest.validUntil, destination.validUntil)
                ) {
                  throw new AntigravitySelectionSuperseded()
                }
                releaseWrite = reserveAntigravityAutomaticLoginWrite()
                if (!releaseWrite) {
                  throw new AntigravitySelectionSuperseded()
                }
              }
            }
          }
        )
        return selected?.activeAccountId === candidate.accountId
          ? { ...trigger, movedTo: candidate.label }
          : undefined
      } catch (error) {
        if (!(error instanceof AntigravitySelectionSuperseded)) {
          throw error
        }
        return undefined
      } finally {
        if (releaseWrite) {
          releaseWrite()
        } else if (
          recorded &&
          deps.settings().automaticAccountSwitchHistory?.antigravity === recorded
        ) {
          deps.saveHistory(previous)
          await deps.flushHistory()
        }
      }
    })
  }
  return undefined
}
