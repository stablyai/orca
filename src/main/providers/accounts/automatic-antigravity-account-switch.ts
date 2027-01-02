import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import {
  automaticAccountSwitchAfter,
  cutCooldownResetAt,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot
} from '#shared/settings/host-owned-settings'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import { readAgySwitchBackups } from '../../antigravity/accounts/agy-quota-group'
import { antigravityChatSignIn } from '../../antigravity/chat/antigravity-chat-account'
import { antigravitySignInHoldsNativeLogin } from '../../antigravity/chat/antigravity-chat-sign-in'
import { findAntigravitySessionTranscript } from '../../antigravity/transcripts/antigravity-transcript-import'
import {
  getAntigravityAccountService,
  getAntigravityAccountVaultPath
} from '../../antigravity/accounts/native-account-host'
import type { AntigravityAccountService } from '../../antigravity/accounts/native-account-service'
import {
  resolvePromptFreeLogin,
  type AntigravityUsageReadDeps
} from '../../antigravity/accounts/native-account-usage-reading'
import { reconcilePendingAntigravitySelection } from '../../antigravity/credentials/native-account-selection-commit'
import { credentialFileExists } from '../../credentials/credential-file-io'
import { sameAccountHome } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { resolveAntigravityHostHome } from '../../rate-limits/providers/antigravity/antigravity-usage-host-program'
import { antigravityHostAccountHome } from '../../antigravity/acp/antigravity-host-acp'
import type { applyAntigravityAccountSelection } from '../../runtime/rpc/methods/accounts/antigravity-account-select'
import { hostShellEnvironmentRevision } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  sameAutomaticSwitchSettings,
  type AccountSwitchSettings,
  type AccountSwitchStatePatch
} from './automatic-account-switch'
import {
  boundedSwitchAwait,
  SWITCH_BOUNDED_TIMEOUT,
  SWITCH_LOCAL_OP_TIMEOUT_MS
} from './automatic-switch-onward'
import { prepareAgyOnwardCut } from './automatic-switch-onward-cuts'
import { recordAgySourceCooldowns } from './automatic-switch-source-recording'
import * as quotaCuts from './automatic-antigravity-quota-cuts'
import { openAgyAttempt, saveLateAgyCooldowns } from './automatic-antigravity-switch-deferral'
import {
  collectAgyGroupResets,
  commitAgySwitchSelection,
  agyStopped,
  recordAgySwitchOnlyStops
} from './automatic-antigravity-switch-commit'
import type {
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip,
  HostAutomaticAccountSwitchRequest
} from './automatic-switch-adapter'

export type { HostAutomaticAccountSwitchRequest }
type Runtime = Parameters<typeof applyAntigravityAccountSelection>[0]
type AgySwitchCutEntry = ReturnType<typeof quotaCuts.readAgySwitchCuts>['cuts'][number]
type AgySwitchSnapshot = NonNullable<ReturnType<typeof readAgySwitchBackups>>
type AgySwitchSnapshotResult =
  | { status: 'ready'; snapshot: AgySwitchSnapshot }
  | { status: 'no-source' }
  | { status: 'reconciled-selection' }

async function filterUnselectedAgyCuts(
  cuts: AgySwitchCutEntry[],
  service: AntigravityAccountService
): Promise<AgySwitchCutEntry[]> {
  if (!cuts.some((entry) => entry.unselected)) {
    return cuts
  }
  const { selectedAccountId, accountIds } = await service.readSelection()
  return selectedAccountId !== null || accountIds.length === 0
    ? cuts.filter((entry) => !entry.unselected)
    : cuts
}

async function prepareAgySwitchServiceAndCuts(
  input: HostAutomaticAccountSwitchRequest,
  settings: AccountSwitchSettings,
  now: number,
  provided?: AntigravityAccountService
) {
  let { cuts } = quotaCuts.readAgySwitchCuts(input, settings, now)
  if (
    cuts.some((e) => e.unselected) &&
    !provided &&
    !(await credentialFileExists(getAntigravityAccountVaultPath()))
  ) {
    cuts = cuts.filter((e) => !e.unselected)
  }
  if (!cuts.length) {
    return input.stop?.('source_unknown')
  }
  const service = provided ?? (await getAntigravityAccountService({ runtime: 'host' }))
  cuts = await filterUnselectedAgyCuts(cuts, service)
  return cuts.length ? { service, cuts } : input.stop?.('source_unknown')
}

async function readAgySwitchSnapshot(
  usageDeps: AntigravityUsageReadDeps,
  paused: ReadonlySet<string>,
  now: number
): Promise<AgySwitchSnapshotResult | undefined> {
  let vault = await usageDeps.store.read()
  if (vault.selectedAccountId !== null) {
    const snapshot = readAgySwitchBackups(vault, usageDeps.parseCredential, paused, now)
    return snapshot ? { status: 'ready', snapshot } : undefined
  }
  if (!vault.accounts.length) {
    return { status: 'no-source' }
  }
  const resolved = await resolvePromptFreeLogin(usageDeps, vault, false)
  let activeId = resolved.verified !== false ? resolved.activeAccountId : null
  if (vault.pendingAutomaticSelection) {
    if (resolved.login?.kind !== 'credential' || !usageDeps.withVaultWrite) {
      return { status: 'no-source' }
    }
    const { credential } = resolved.login
    const next = await usageDeps.withVaultWrite(async () => {
      const latest = await usageDeps.store.read()
      if (!latest.pendingAutomaticSelection) {
        return latest
      }
      if (!reconcilePendingAntigravitySelection(latest, credential, usageDeps)) {
        return null
      }
      await usageDeps.store.write(latest)
      return latest
    })
    if (!next) {
      return { status: 'no-source' }
    }
    vault = next
    if (vault.selectedAccountId !== null) {
      return { status: 'reconciled-selection' }
    }
    const match = usageDeps.resolveLogin(vault.accounts, credential)
    activeId = match.status === 'match' ? match.account.id : null
  }
  const snapshot = activeId
    ? readAgySwitchBackups(vault, usageDeps.parseCredential, paused, now, activeId)
    : undefined
  return snapshot ? { status: 'ready', snapshot } : { status: 'no-source' }
}

const snapshotStopReason = (
  result: AgySwitchSnapshotResult | undefined
): 'could-not-check' | 'person_or_newer_work' | 'source_unknown' =>
  !result
    ? 'could-not-check'
    : result.status === 'reconciled-selection'
      ? 'person_or_newer_work'
      : 'source_unknown'

const resolveAgyEntrySource = (
  entry: AgySwitchCutEntry,
  selected: string,
  explicit: boolean,
  local: boolean
) =>
  entry.unselected && explicit
    ? undefined
    : entry.trigger.spentHost && !local
      ? selected
      : entry.unselected
        ? selected
        : entry.source

export async function switchAntigravityAfterLimit(
  input: HostAutomaticAccountSwitchRequest,
  deps: {
    runtime: Runtime
    settings: () => AccountSwitchSettings
    saveState: (patch: AccountSwitchStatePatch) => void
    flushState: () => Promise<void>
    launchEnvironment: (settings: AccountSwitchSettings) => Promise<NodeJS.ProcessEnv>
    now: () => number
    service?: Awaited<ReturnType<typeof getAntigravityAccountService>>
  }
): Promise<AutomaticAccountSwitchResult | undefined> {
  const prepared = await prepareAgySwitchServiceAndCuts(
    input,
    deps.settings(),
    deps.now(),
    deps.service
  )
  if (!prepared) {
    return undefined
  }
  const { service, cuts } = prepared
  const request = { cuts, isCurrent: input.isCurrent }
  return quotaCuts.withQueuedAgyCuts(service, request, async (waiting) => {
    // A preceding selection may have rolled back its tentative cooldowns while this cut waited.
    let settings = deps.settings()
    const now = deps.now()
    const eligibleCuts = await filterUnselectedAgyCuts(
      quotaCuts
        .readAgySwitchCuts(input, settings, now)
        .cuts.filter((e) => !e.trigger.cut.switchOnly || !agyStopped(service, e.cutId)),
      service
    )
    if (!eligibleCuts.length) {
      return input.stop?.('person_or_newer_work')
    }
    const sameSettings = (latest = deps.settings()) =>
      !antigravitySignInHoldsNativeLogin() &&
      sameAutomaticSwitchSettings('antigravity', settings, latest) &&
      latest.antigravityChatAuth === settings.antigravityChatAuth &&
      latest.nativeChatInheritShellEnvironment === settings.nativeChatInheritShellEnvironment &&
      latest.nativeChatShellEnvironmentVariables === settings.nativeChatShellEnvironmentVariables
    const run = await openAgyAttempt(service, input.isCurrent, eligibleCuts, deps.now, sameSettings)
    if ('result' in run) {
      return run.result ?? input.stop?.(sameSettings() ? 'could-not-check' : 'person_or_newer_work')
    }
    const signIn = antigravityChatSignIn.get().revision
    const envRev = hostShellEnvironmentRevision()
    const hostTarget = { runtime: 'host' as const, wslDistro: null }
    const stillValid = () =>
      isAutomaticSwitchingOn(settings, 'antigravity') &&
      sameSettings() &&
      antigravityChatSignIn.get().revision === signIn &&
      hostShellEnvironmentRevision() === envRev

    const deadlineAt = now + SWITCH_LOCAL_OP_TIMEOUT_MS
    const bound = <T>(p: Promise<T>) =>
      boundedSwitchAwait(p, deadlineAt, deps.now).catch((e: unknown) =>
        e === SWITCH_BOUNDED_TIMEOUT ? input.stop?.('timeout') : Promise.reject(e)
      )
    const snapshotResult = await bound(
      service.runPromptFreeUsageOp((usageDeps) =>
        readAgySwitchSnapshot(usageDeps, readPausedAccountIds(settings, 'antigravity'), now)
      )
    )
    if (snapshotResult?.status !== 'ready') {
      return run.settle(input.stop?.(snapshotStopReason(snapshotResult)))
    }
    const { snapshot } = snapshotResult
    const env = stillValid() ? await bound(deps.launchEnvironment(settings)) : undefined
    if (!env || !stillValid()) {
      return run.settle(input.stop?.(!env ? 'could-not-check' : 'person_or_newer_work'))
    }
    const homePath = resolveAntigravityHostHome(env, process.platform)
    const hostHome = antigravityHostAccountHome(homePath)
    // Record verified source cooldowns independently of current selection, backups, or switch outcome.
    settings = recordAgySourceCooldowns(
      eligibleCuts,
      automaticAccountSwitchAfter(settings, 'antigravity'),
      now,
      snapshot.accountIds,
      hostHome,
      input.isCurrent,
      deps
    )
    const pickCandidate = quotaCuts.createAgyCandidatePicker(
      snapshot.backups,
      settings,
      hostTarget,
      now,
      STALE_THRESHOLD_MS,
      stillValid
    )
    const reasons: AutomaticAccountSwitchSkip[] = []
    const stops: string[] = []
    const selected = snapshot.selectedAccountId
    const saveStops = async () => {
      if (stops.length && stillValid()) {
        settings = await recordAgySwitchOnlyStops(stops, selected, deadlineAt, service, deps)
      }
    }
    const allowUnselected = !snapshot.explicitSelection
    const local = run.due.some(
      (entry) =>
        resolveAgyEntrySource(entry, selected, snapshot.explicitSelection, true) === selected &&
        sameAccountHome(entry.trigger.home, hostHome) &&
        input.isCurrent(entry.trigger)
    )
    for (const entry of run.due) {
      const entryDeadlineAt = deps.now() + SWITCH_LOCAL_OP_TIMEOUT_MS
      const { trigger, cutId, handle, group } = entry
      const source = resolveAgyEntrySource(entry, selected, snapshot.explicitSelection, local)
      const { cut, home, onward } = trigger
      if (
        !source ||
        source !== snapshot.selectedAccountId ||
        !sameAccountHome(home, hostHome) ||
        !input.isCurrent(trigger)
      ) {
        continue
      }
      const handled = readAutomaticAccountSwitchHandledCuts(settings, 'antigravity')
      const onwardState = await prepareAgyOnwardCut(
        { trigger, cutId, source, handled, snapshot, service, stillValid },
        {
          ...deps,
          flushState: () =>
            boundedSwitchAwait(deps.flushState(), deadlineAt, deps.now).catch(() => {})
        },
        () => (settings = deps.settings()),
        reasons
      )
      if (!stillValid()) {
        return run.settle(input.stop?.('person_or_newer_work'))
      }
      if (onwardState.skip) {
        continue
      }
      const visited = new Set([...readHandledSwitchRoot(handled, cutId).visited, source])
      const resolution = onwardState.exhausted
        ? { reason: 'no-other-account' as const }
        : snapshot.backups.length
          ? pickCandidate(group, visited)
          : { reason: snapshot.noBackupReason }
      if (!resolution || !stillValid()) {
        return run.settle(input.stop?.('person_or_newer_work'))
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
        const transcript = await bound(
          findAntigravitySessionTranscript({
            sessionId: trigger.id,
            providerSessionId: handle.nativeId,
            accountHome: home,
            launchEnv: env
          })
        )
        if (transcript === undefined || !stillValid()) {
          return run.settle(input.stop?.('person_or_newer_work'))
        }
        if (!input.isCurrent(trigger)) {
          continue
        }
        if (!transcript) {
          if (!onward && cut.switchOnly) {
            stops.push(cutId)
          }
          await onwardState.pushReason('history-cannot-move')
          continue
        }
      }
      await saveStops()
      if (!current()) {
        return run.settle(input.stop?.('person_or_newer_work'))
      }
      const triggerResetAt = onward
        ? onward.cause === 'quota'
          ? cutCooldownResetAt({ resetsAt: onward.resetsAt, turnEndedAt: onward.signedOutAt }, now)
          : 0
        : cut.switchOnly
          ? 0
          : cutCooldownResetAt(cut, now)
      const resets = collectAgyGroupResets(
        eligibleCuts,
        source,
        group,
        cutId,
        trigger.spentHost ? entryDeadlineAt : triggerResetAt,
        now,
        {
          isCurrent: input.isCurrent,
          handled: readAutomaticAccountSwitchHandledCuts(settings, 'antigravity'),
          reasons,
          accountCount: snapshot.accountCount,
          triggerHop: onwardState.hop,
          candidateAccountId: candidate.accountId,
          allowUnselected
        }
      )
      const scanned = new Set<quotaCuts.QueuedCuts>()
      const outcome = await commitAgySwitchSelection({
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
        allowUnselected,
        homePath,
        entryDeadlineAt,
        current,
        swallows: run.swallows,
        service,
        stop: input.stop && ((reason) => input.stop?.(run.blocked() ? 'could-not-check' : reason)),
        commitAtCut: input.commitAtCut,
        onSettingsUpdated: (next) => (settings = next),
        deps
      })
      if (outcome) {
        // Selection already committed, so its normal pane move must still run on a save failure.
        await saveLateAgyCooldowns(waiting, source, home, deps, scanned, allowUnselected).catch(
          (err: unknown) =>
            console.warn('[runtime] could not persist concurrent Antigravity quota resets', err)
        )
      }
      return run.end(outcome, entry, reasons)
    }
    await saveStops()
    if (reasons.length && !stillValid()) {
      return run.settle(input.stop?.('person_or_newer_work'))
    }
    input.stop?.('source_unknown')
    return run.settle(reasons.length ? { reasons } : undefined)
  })
}
