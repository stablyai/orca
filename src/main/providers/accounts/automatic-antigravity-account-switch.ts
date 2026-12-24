import * as hostSettings from '../../../shared/settings/host-owned-settings'
import { readPausedAccountIds } from '../../../shared/settings/paused-accounts'
import type { AutomaticAccountSwitchReason } from '../../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { readAgySwitchBackups } from '../../antigravity/agy-quota-group'
import { antigravityChatSignIn } from '../../antigravity/antigravity-chat-account'
import { antigravitySignInHoldsNativeLogin } from '../../antigravity/antigravity-chat-sign-in'
import { findAntigravitySessionTranscript } from '../../antigravity/antigravity-transcript-import'
import { getAntigravityAccountService } from '../../antigravity/native-account-host'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { antigravityHostAccountHome } from '../../antigravity/antigravity-host-acp'
import type { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { hostShellEnvironmentRevision } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import * as managed from './automatic-account-switch'
import * as onw from './automatic-switch-onward'
import { prepareAgyOnwardCut } from './automatic-switch-onward-cuts'
import { recordAgySourceCooldowns } from './automatic-switch-source-recording'
import * as quotaCuts from './automatic-antigravity-quota-cuts'
import * as deferral from './automatic-antigravity-switch-deferral'
import * as commit from './automatic-antigravity-switch-commit'
import * as adapter from './automatic-switch-adapter'

export type {
  AutomaticAccountSwitchOutcome,
  AutomaticAccountSwitchResult,
  HostAutomaticAccountSwitchRequest
} from './automatic-switch-adapter'
type Runtime = Parameters<typeof applyAntigravityAccountSelection>[0]

export async function switchAntigravityAfterLimit(
  input: adapter.HostAutomaticAccountSwitchRequest,
  deps: {
    runtime: Runtime
    settings: () => managed.AccountSwitchSettings
    saveState: (patch: managed.AccountSwitchStatePatch) => void
    flushState: () => Promise<void>
    launchEnvironment: (settings: managed.AccountSwitchSettings) => Promise<NodeJS.ProcessEnv>
    now: () => number
    service?: Awaited<ReturnType<typeof getAntigravityAccountService>>
  }
): Promise<adapter.AutomaticAccountSwitchOutcome> {
  const stop = (r: AutomaticAccountSwitchReason = 'person_or_newer_work') => ({ stopped: r })
  const initialSettings = deps.settings()
  const initialNow = deps.now()
  const { cuts } = quotaCuts.readAgySwitchCuts(input, initialSettings, initialNow)
  if (!cuts.length) {
    return stop(adapter.classifyEmptyAgyCuts(input, initialSettings, initialNow))
  }
  const service = deps.service ?? (await getAntigravityAccountService({ runtime: 'host' }))
  return quotaCuts.withQueuedAgyCuts(
    service,
    { cuts, isCurrent: input.isCurrent },
    async (waiting) => {
      // A preceding selection may have rolled back its tentative cooldowns while this cut waited.
      let settings = deps.settings()
      const now = deps.now()
      const eligibleCuts = quotaCuts
        .readAgySwitchCuts(input, settings, now)
        .cuts.filter((e) => !e.trigger.cut.switchOnly || !commit.agyStopped(service, e.cutId))
      if (!eligibleCuts.length) {
        return stop(adapter.classifyEmptyAgyCuts(input, settings, now))
      }
      const sameSettings = (latest = deps.settings()) =>
        !antigravitySignInHoldsNativeLogin() &&
        managed.sameAutomaticSwitchSettings('antigravity', settings, latest) &&
        latest.antigravityChatAuth === settings.antigravityChatAuth &&
        latest.nativeChatInheritShellEnvironment === settings.nativeChatInheritShellEnvironment &&
        latest.nativeChatShellEnvironmentVariables === settings.nativeChatShellEnvironmentVariables
      const run = await deferral.openAgyAttempt(
        service,
        input.isCurrent,
        eligibleCuts,
        deps.now,
        sameSettings
      )
      if ('result' in run) {
        return run.result ?? stop()
      }
      const settle = (r?: AutomaticAccountSwitchReason) => run.settle() ?? stop(r)
      const signIn = antigravityChatSignIn.get().revision
      const envRev = hostShellEnvironmentRevision()
      const hostTarget = { runtime: 'host' as const, wslDistro: null }
      const stillValid = () =>
        settings.automaticAccountSwitching === true &&
        sameSettings() &&
        antigravityChatSignIn.get().revision === signIn &&
        hostShellEnvironmentRevision() === envRev

      const deadlineAt = now + onw.SWITCH_LOCAL_OP_TIMEOUT_MS
      const bound = <T>(p: Promise<T>) =>
        onw.boundedSwitchAwait(p, deadlineAt, deps.now).then(
          (v) => ({ ok: true as const, v }),
          (e: unknown) =>
            e === onw.SWITCH_BOUNDED_TIMEOUT ? ({ ok: false as const } as const) : Promise.reject(e)
        )
      let snapStop: AutomaticAccountSwitchReason | undefined
      const snapRes = await bound(
        service.runPromptFreeUsageOp(async ({ store, parseCredential }) => {
          const vault = await store.read()
          const paused = readPausedAccountIds(settings, 'antigravity')
          const read = readAgySwitchBackups(vault, parseCredential, paused, now)
          if (!read) {
            const hasSel = vault.accounts.some((a) => a.id === vault.selectedAccountId)
            snapStop = vault.pendingAutomaticSelection
              ? 'person_or_newer_work'
              : !vault.selectedAccountId || !hasSel
                ? 'source_unknown'
                : 'switch_failed'
          }
          return read
        })
      )
      const snapshot = snapRes.ok ? snapRes.v : undefined
      const envRes =
        snapshot && stillValid() ? await bound(deps.launchEnvironment(settings)) : undefined
      const env = envRes?.ok ? envRes.v : undefined
      if (!snapRes.ok || (envRes && !envRes.ok) || !snapshot || !env || !stillValid()) {
        const timedOut = !snapRes.ok || (envRes && !envRes.ok)
        const stopped: AutomaticAccountSwitchReason = timedOut
          ? 'timeout'
          : !stillValid()
            ? 'person_or_newer_work'
            : !snapshot
              ? (snapStop ?? 'could-not-check')
              : 'could-not-check'
        return run.settle() ?? { stopped }
      }
      const homePath = resolveAntigravityHostHome(env, process.platform)
      const hostHome = antigravityHostAccountHome(homePath)
      const after = hostSettings.automaticAccountSwitchAfter(settings, 'antigravity')
      settings = recordAgySourceCooldowns(
        eligibleCuts,
        after,
        now,
        snapshot.accountIds,
        hostHome,
        input.isCurrent,
        deps
      )
      const cooldowns = settings.accountCooldowns?.antigravity
      const pickCandidate = quotaCuts.createAgyCandidatePicker(
        snapshot.backups,
        cooldowns,
        hostTarget,
        now,
        STALE_THRESHOLD_MS,
        stillValid
      )
      const reasons: adapter.AutomaticAccountSwitchSkip[] = []
      const stops: string[] = []
      const selected = snapshot.selectedAccountId
      const saveStops = async () => {
        if (stops.length && stillValid()) {
          settings = await commit.recordAgySwitchOnlyStops(
            stops,
            selected,
            deadlineAt,
            service,
            deps
          )
        }
      }
      for (const entry of run.due) {
        const entryDeadlineAt = deps.now() + onw.SWITCH_LOCAL_OP_TIMEOUT_MS
        const { trigger, cutId, source, handle, group } = entry
        const { cut, home, onward } = trigger
        if (
          source !== snapshot.selectedAccountId ||
          !sameAccountHome(home, hostHome) ||
          !input.isCurrent(trigger)
        ) {
          continue
        }
        const handled = hostSettings.readAutomaticAccountSwitchHandledCuts(settings, 'antigravity')
        const flush = () =>
          onw.boundedSwitchAwait(deps.flushState(), deadlineAt, deps.now).catch(() => {})
        const onwardState = await prepareAgyOnwardCut(
          { trigger, cutId, source, handled, snapshot, service, stillValid },
          { ...deps, flushState: flush },
          () => (settings = deps.settings()),
          reasons
        )
        if (!stillValid()) {
          return settle()
        }
        if (onwardState.skip) {
          continue
        }
        const root = hostSettings.readHandledSwitchRoot(handled, cutId)
        const visited = new Set([...root.visited, source])
        const resolution = onwardState.exhausted
          ? { reason: 'no-other-account' as const }
          : snapshot.backups.length
            ? pickCandidate(group, visited)
            : { reason: snapshot.noBackupReason }
        if (!resolution || !stillValid()) {
          return settle()
        }
        if ('reason' in resolution) {
          if (!onward && cut.switchOnly) {
            stops.push(cutId)
          }
          await onwardState.pushReason(resolution.reason)
          continue
        }
        const { candidate } = resolution
        const current = () => stillValid() && input.isCurrent(trigger)
        if (handle && (onward ? onwardState.cause !== 'quota' : cut.switchOnly)) {
          const tArgs = {
            sessionId: trigger.id,
            providerSessionId: handle.nativeId,
            accountHome: home,
            launchEnv: env
          }
          const tRes = await bound(findAntigravitySessionTranscript(tArgs))
          if (!tRes.ok || !stillValid()) {
            return settle(tRes.ok ? 'person_or_newer_work' : 'timeout')
          }
          if (!input.isCurrent(trigger)) {
            continue
          }
          if (!tRes.v) {
            if (!onward && cut.switchOnly) {
              stops.push(cutId)
            }
            await onwardState.pushReason('history-cannot-move')
            continue
          }
        }
        await saveStops()
        if (!current()) {
          return settle()
        }
        const quotaCut = onward
          ? onward.cause === 'quota'
            ? { resetsAt: onward.resetsAt, turnEndedAt: onward.signedOutAt }
            : null
          : cut.switchOnly
            ? null
            : cut
        const triggerResetAt = quotaCut ? hostSettings.cutCooldownResetAt(quotaCut, now) : 0
        const latestHandled = hostSettings.readAutomaticAccountSwitchHandledCuts(
          settings,
          'antigravity'
        )
        const resets = commit.collectAgyGroupResets(
          eligibleCuts,
          source,
          group,
          cutId,
          triggerResetAt,
          now,
          {
            isCurrent: input.isCurrent,
            handled: latestHandled,
            reasons,
            accountCount: snapshot.accountCount,
            triggerHop: onwardState.hop,
            chargeTrigger: adapter.isProvenChargeCut(trigger),
            candidateAccountId: candidate.accountId
          }
        )
        const scanned = new Set<quotaCuts.QueuedCuts>()
        const outcome = await commit.commitAgySwitchSelection({
          scanned,
          trigger,
          cutId,
          source,
          group,
          candidate,
          chosen: snapshot.backups.find((b) => b.account.id === candidate.accountId),
          ...resets,
          eligibleCuts,
          reasons,
          onwardMeta: onward ? onwardState : undefined,
          waiting,
          homePath,
          entryDeadlineAt,
          current,
          swallows: run.swallows,
          service,
          commitAtCut: input.commitAtCut,
          onSettingsUpdated: (next) => (settings = next),
          deps
        })
        if (outcome) {
          // Selection already committed, so its normal pane move must still run on a save failure.
          await deferral
            .saveLateAgyCooldowns(waiting, source, home, deps, scanned)
            .catch((err: unknown) =>
              console.warn('[runtime] could not persist concurrent Antigravity quota resets', err)
            )
        }
        const at = deps.now()
        const timedOut = (quotaCut === null || triggerResetAt > at) && at >= entryDeadlineAt
        return run.end(outcome, entry, reasons) ?? stop(timedOut ? 'timeout' : undefined)
      }
      await saveStops()
      return run.settle(reasons.length && stillValid() ? { reasons } : undefined) ?? stop()
    }
  )
}
