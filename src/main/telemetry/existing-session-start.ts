import { agentCliInstallationProblemOf } from '../native-chat/agent-launch/agent-cli-installation-error'
import type { Measurement } from './session-account-measurement'
import { claimMismatch, pending, type Observation } from './pending-session-starts'
import { measuredKeepMismatch } from './event-sampling'
import { hostSelectionId } from '../providers/accounts/host-account-mutation-queue'
import { normalizeHostAccountPick } from '#shared/agent-accounts/managed-account-types'
import {
  resolveClaudePaneFolder,
  claudeConfigFolderKey,
  claudeTranscriptConfigDir
} from '#shared/agent-accounts/claude/claude-pane-account-folder'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { JournalWriterCommit } from '../native-chat/agent-session-journal/writing/journal-writer-changes'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import {
  pendingAccountMove,
  provenAccountId
} from '../runtime/agent-session/records/agent-session-account-move'
import { manualAccountMovesEnabled } from '../runtime/agent-session/launch/structured-agent-account-route'
import { getClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { isTelemetryEnabled, sessionStartStore, track } from './client'

type Event = EventProps<'existing_session_started'>
type Owner = string | null | undefined
type Turn = Event['first_turn']

function observe(
  provider: string | undefined,
  surface: Event['surface'],
  readOwner: (kept?: readonly { id: string }[]) => Owner,
  key: string,
  fence?: number,
  conversation = key
) {
  if ((provider !== 'claude' && provider !== 'codex') || !isTelemetryEnabled()) {
    return
  }
  const settings = sessionStartStore()?.getSettings()
  if (!settings) {
    return
  }
  const accounts =
    provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
  if (!accounts || accounts.length < 2) {
    return
  }
  const selection =
    provider === 'claude'
      ? settings.activeClaudeManagedAccountIdsByRuntime
      : settings.activeCodexManagedAccountIdsByRuntime
  const selected = hostSelectionId(provider, settings)
  const pick = normalizeHostAccountPick(selection?.hostPick, selected)
  const last_pick = pick?.by ?? 'none'
  const enabled = manualAccountMovesEnabled(provider)
  const owner = readOwner(enabled && pick?.keep ? accounts : undefined)
  const keep = last_pick === 'person' && (!enabled || pick?.keep)
  const wanted = keep && owner !== undefined ? 'own' : 'current'
  const saved = accounts.find((a) => a.id === owner)
  const reason =
    owner === undefined
      ? 'unknown_owner'
      : owner === null
        ? undefined
        : !saved
          ? 'removed'
          : saved.signedOutAt !== undefined
            ? 'signed_out'
            : undefined
  pending.get(key)?.finish()
  const timer = setTimeout(
    () => finish(observation.settled ?? (observation.running ? 'running' : 'none')),
    300_000
  ).unref()
  const observation: Observation = { fence, provider, finish }
  pending.set(key, observation)
  function finish(first_turn?: Turn, failure?: Event['reason']) {
    if (pending.get(key) !== observation) {
      return
    }
    clearTimeout(timer)
    pending.delete(key)
    if (!first_turn || !isTelemetryEnabled()) {
      return
    }
    const actual = observation.actual
    const ran_on = failure
      ? 'not_started'
      : actual === undefined
        ? 'unknown'
        : actual === selected && wanted === 'current'
          ? 'current'
          : actual === owner
            ? 'own'
            : actual === selected
              ? 'current'
              : actual === null
                ? 'system_default'
                : 'other'
    try {
      const event: Event = {
        provider: observation.provider,
        surface,
        last_pick,
        wanted,
        ran_on,
        reason:
          failure === 'cannot_check' && reason && reason !== 'unknown_owner'
            ? reason
            : (failure ?? observation.measurementReason ?? reason),
        first_turn
      }
      if (enabled && pick?.keep && measuredKeepMismatch(wanted, ran_on)) {
        if (claimMismatch(sessionStartStore(), [provider, surface, conversation].join(':'))) {
          track('existing_session_started', event, 'kept-mismatch')
        }
      } else {
        track('existing_session_started', event)
      }
    } catch {
      /* Telemetry must not interrupt a turn. */
    }
  }
  return observation
}

export function chatStart(record: AgentSessionRecord, target?: { accountId: string | null }) {
  if (
    record.lease.claimStatus === 'live' ||
    !record.providerHandleChain.length ||
    record.location.wslDistro !== null
  ) {
    return
  }
  return observe(
    record.provider,
    'chat',
    // Under Keep, a chat's own account is the one a person last moved it to.
    (kept) => {
      const move = kept && (target ?? pendingAccountMove(record))
      return move && (move.accountId === null || kept.some(({ id }) => id === move.accountId))
        ? move.accountId
        : provenAccountId(record)
    },
    record.sessionId,
    record.lease.runtimeFence
  )
}

export function startRefused(observation: Observation | undefined, error: unknown) {
  if (!observation) {
    return
  }
  const reason = error instanceof Error && 'reason' in error ? error.reason : undefined
  if (agentCliInstallationProblemOf(error)?.agent === 'claude') {
    observation.finish('refused', 'old_cli')
  } else if (reason === 'removed' || reason === 'signed_out' || reason === 'cannot_check') {
    observation.finish('refused', reason)
  } else if (reason === 'notSignedIn') {
    observation.finish('refused', 'signed_out')
  } else if (reason === 'claudeAccountFolderMissing' || reason === 'claudeAccountSetupFailed') {
    observation.finish('refused', 'cannot_check')
  } else {
    observation.finish()
  }
}

export function runningAccount(id: string, fence: number, reply: () => Promise<Measurement>) {
  const observation = pending.get(id)
  if (!observation || observation.fence !== fence || !isTelemetryEnabled()) {
    return
  }
  observation.measuring = true
  void Promise.resolve()
    .then(reply)
    .then((result) => {
      observation.actual = result.actual
      observation.measurementReason = result.reason
    })
    .catch(() => {})
    .finally(() => {
      observation.measuring = false
      if (observation.settled) {
        observation.finish(observation.settled)
      }
    })
}

export function chatTurn(id: string, fence: number | undefined, commit: JournalWriterCommit) {
  const observation = pending.get(id)
  if (!observation || observation.fence !== fence || fence === undefined) {
    return
  }
  const items = commit.publication?.items ?? []
  observation.limited ||= items.some(
    (item) =>
      !item.recovered &&
      isRootAgentJournalItem(item) &&
      item.body.kind === 'status' &&
      item.body.failure?.kind === 'usageLimitReached'
  )
  for (const item of items) {
    if (item.recovered || !isRootAgentJournalItem(item)) {
      continue
    }
    const { body } = item
    if (body.kind === 'turn' && body.state === 'running') {
      observation.running = true
    }
    if (body.kind === 'turn' && body.state !== 'running' && !body.steered) {
      observation.settled ??= observation.limited
        ? 'limited'
        : body.outcome === 'success'
          ? 'completed'
          : body.outcome === 'failure'
            ? 'failed'
            : 'none'
      if (!observation.measuring) {
        observation.finish(observation.settled)
      }
      return
    }
  }
}

function transcriptOwner(provider: string, path?: string): Owner {
  if (!path) {
    return
  }
  const s = sessionStartStore()?.getSettings()
  if (provider === 'claude') {
    const saved = s?.claudeManagedAccounts?.filter(
      (row) => resolveClaudePaneFolder(path, [row], undefined, process.platform)?.kind === 'account'
    )
    if (saved?.length) {
      return saved.length === 1 ? saved[0].id : undefined
    }
    const home = getClaudeProfileRouter()?.systemDefaultHome()
    if (
      home &&
      claudeConfigFolderKey(claudeTranscriptConfigDir(path) ?? '') === claudeConfigFolderKey(home)
    ) {
      return null
    }
  }
  return undefined
}

export function terminalStart(
  provider: string | undefined | null,
  path: string | undefined,
  token?: string,
  error?: unknown,
  conversation?: string
) {
  const observation = observe(
    provider ?? undefined,
    'terminal',
    () => transcriptOwner(provider ?? '', path),
    `pty:${token}`,
    undefined,
    conversation
  )
  if (error) {
    startRefused(observation, error)
  } else if (!token) {
    observation?.finish('none')
  }
}

export function terminalHook(row: AgentHookEventPayload, livePath?: string) {
  if (!row.launchToken || row.isReplay || row.providerSessionOnly) {
    return
  }
  const observation = pending.get(`pty:${row.launchToken}`)
  if (!observation || row.payload.agentType !== observation.provider) {
    return
  }
  if (livePath) {
    observation.actual = transcriptOwner(observation.provider, livePath)
  }
  const main = row.payload.mainAgent
  observation.running ||= main?.state === 'working'
  if (!row.payload.sessionBoundary && row.turnEndedAt && main?.state === 'done') {
    observation.finish(
      main.failure?.usageLimit
        ? 'limited'
        : main.outcome === 'success'
          ? 'completed'
          : main.outcome === 'failure'
            ? 'failed'
            : 'none'
    )
  }
}
