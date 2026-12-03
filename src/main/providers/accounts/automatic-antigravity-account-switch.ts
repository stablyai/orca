import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { nextAccountInOrder } from '../../../shared/agent-accounts/next-account-in-order'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchHistory
} from '../../../shared/settings/host-owned-settings'
import { readAgyConversationBackend } from '../../antigravity/agy-conversation-backend'
import {
  antigravitySignInHoldsNativeLogin,
  antigravitySignInRevision,
  reserveAntigravityAutomaticLoginWrite
} from '../../antigravity/antigravity-chat-sign-in'
import { savedChatAuthIsPersonal } from '../../antigravity/antigravity-chat-route'
import { ANTIGRAVITY_TRANSCRIPT_IMPORT } from '../../antigravity/antigravity-transcript-import'
import {
  antigravityQuotaSource,
  type AntigravityQuotaEvidence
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
import { selectAntigravityAccountAutomatically } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import type {
  AccountSwitchSettings,
  AutomaticAccountSwitchResult,
  HostAutomaticAccountSwitchRequest
} from './automatic-account-switch'

type History = AutomaticAccountSwitchHistory['antigravity']
type Runtime = Parameters<typeof selectAntigravityAccountAutomatically>[0]

export async function switchAntigravityAfterLimit(
  input: HostAutomaticAccountSwitchRequest,
  deps: {
    runtime: Runtime
    rateLimits: Pick<
      RateLimitService,
      'readAntigravityQuotaEvidence' | 'antigravityAutomaticReading'
    >
    settings: () => AccountSwitchSettings
    saveHistory: (history: History) => void
    flushHistory: () => Promise<void>
    launchEnvironment: (settings: AccountSwitchSettings) => Promise<NodeJS.ProcessEnv>
    launchEnvironmentRevision: () => number
    now: () => number
    service?: Awaited<ReturnType<typeof getAntigravityAccountService>>
  }
): Promise<AutomaticAccountSwitchResult | undefined> {
  let settings = deps.settings()
  const after = automaticAccountSwitchAfter(settings, 'antigravity')
  const reading = deps.rateLimits.antigravityAutomaticReading()
  const now = deps.now()
  if (
    after >= now ||
    !reading ||
    !savedChatAuthIsPersonal(settings.antigravityChatAuth) ||
    antigravitySignInHoldsNativeLogin()
  ) {
    return undefined
  }
  const service = deps.service ?? (await getAntigravityAccountService({ runtime: 'host' }))
  if (!service.automaticSelectionIdle()) {
    return undefined
  }
  const previous = settings.automaticAccountSwitchHistory?.antigravity
  const signIn = antigravitySignInRevision()
  const environmentRevision = deps.launchEnvironmentRevision()
  for (const trigger of input.cuts) {
    const { record, cut, home } = trigger
    const launch = input.agyQuotaLaunch?.(trigger)
    if (!launch || cut.chain !== 0 || cut.turnEndedAt <= after || !input.isCurrent(trigger)) {
      continue
    }
    const quota = { hostId: input.hostId, record, cut, launch }
    const source = antigravityQuotaSource(quota, reading, now)
    const handle = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
    const backend = readAgyConversationBackend(handle?.resumeCursor)
    if (
      !source ||
      handle?.agent !== 'antigravity' ||
      handle.transport !== 'acp' ||
      backend?.auth !== 'agy-login' ||
      backend.model !== launch.modelId ||
      !sameAccountHome(home, record.accountHome)
    ) {
      continue
    }
    const current = () =>
      deps.settings() === settings &&
      deps.rateLimits.antigravityAutomaticReading() === reading &&
      antigravitySignInRevision() === signIn &&
      !antigravitySignInHoldsNativeLogin() &&
      deps.launchEnvironmentRevision() === environmentRevision &&
      input.isCurrent(trigger) &&
      input.agyQuotaLaunch?.(trigger)?.modelId === launch.modelId &&
      antigravityQuotaSource(quota, reading, deps.now()) === source
    const env = await deps.launchEnvironment(settings)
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
    if (
      !transcript ||
      !store ||
      !(await ANTIGRAVITY_TRANSCRIPT_IMPORT.admitTranscriptPath({
        store,
        transcriptPath: transcript
      })) ||
      !current()
    ) {
      continue
    }
    const evidence = await deps.rateLimits.readAntigravityQuotaEvidence(quota)
    const advances =
      previous?.advances.filter(({ spentUntil }) => spentUntil === null || spentUntil > now) ?? []
    const holds = new Map(advances.map(({ accountId, spentUntil }) => [accountId, spentUntil]))
    const choose = (proof: AntigravityQuotaEvidence) => {
      const time = deps.now()
      const candidates = proof.candidates.filter(({ validUntil }) => validUntil > time)
      const choice = nextAccountInOrder({
        accounts: candidates.map(({ accountId, label }) => ({
          id: accountId,
          label,
          signedIn: true,
          canOpen: true
        })),
        current: { id: source, spentUntil: proof.spentUntil },
        holds
      })
      return choice.kind === 'account'
        ? candidates.find(({ accountId }) => accountId === choice.id)
        : undefined
    }
    const candidate = evidence?.accountId === source ? choose(evidence) : undefined
    if (!candidate || !current()) {
      return undefined
    }
    const through = input.cuts.reduce(
      (latest, other) =>
        other.cut.turnEndedAt <= now &&
        input.isCurrent(other) &&
        usageLimitCutLaunch(other.record.launchedAccount, other.cut.fence).accountId === source
          ? Math.max(latest, other.cut.turnEndedAt)
          : latest,
      cut.turnEndedAt
    )
    return input.commitAtCut(trigger, async () => {
      if (!current()) {
        return undefined
      }
      let recorded: History
      let releaseWrite: (() => void) | undefined
      try {
        const selected = await selectAntigravityAccountAutomatically(
          deps.runtime,
          service,
          candidate.accountId,
          {
            source,
            reading,
            prepare: async (latest) => {
              const destination = choose(latest)
              if (!current() || destination?.accountId !== candidate.accountId) {
                return undefined
              }
              recorded = {
                through,
                advances: [
                  ...advances.filter(({ accountId }) => accountId !== source),
                  {
                    accountId: source,
                    spentUntil: Math.max(
                      latest.spentUntil,
                      cut.resetsAt ?? 0,
                      holds.get(source) ?? 0
                    ),
                    exhaustedAt: reading.updatedAt
                  }
                ]
              }
              deps.saveHistory(recorded)
              settings = deps.settings()
              await deps.flushHistory()
              if (!(await agySignsInWithPersonalGoogle(homePath))) {
                return undefined
              }
              return () => {
                const time = deps.now()
                if (!current() || time >= Math.min(latest.validUntil, destination.validUntil)) {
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
