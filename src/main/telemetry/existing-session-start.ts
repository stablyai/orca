import { pending, type Observation } from './pending-session-starts'
import { agentCliInstallationProblemOf } from '../native-chat/agent-launch/agent-cli-installation-error'
import { hostSelectionId } from '../providers/accounts/host-account-mutation-queue'
import { normalizeHostAccountPick } from '../../shared/agent-accounts/managed-account-types'
import type { CodexAppServerRpc } from '../codex/app-server/codex-app-server-session'
import { isPlainRecord } from '../../shared/validation/plain-record'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import {
  resolveClaudePaneFolder,
  claudeConfigFolderKey,
  claudeTranscriptConfigDir
} from '../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import type { AgentHookEventPayload } from '../../shared/agent-hook-listener/listener-event'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { JournalWriterCommit } from '../native-chat/agent-session-journal/writing/journal-writer-changes'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
import { provenAccountId } from '../runtime/agent-session/records/agent-session-account-move'
import { manualAccountMovesEnabled } from '../runtime/agent-session/launch/structured-agent-account-route'
import { getClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { isTelemetryEnabled, sessionStartSettings, track } from './client'

type Event = EventProps<'existing_session_started'>
type Owner = string | null | undefined
type Turn = Event['first_turn']

function observe(
  provider: string | undefined,
  surface: Event['surface'],
  readOwner: () => Owner,
  key: string,
  fence?: number
) {
  if ((provider !== 'claude' && provider !== 'codex') || !isTelemetryEnabled()) {
    return
  }
  const settings = sessionStartSettings()
  if (!settings) {
    return
  }
  const accounts =
    provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
  if (!accounts || accounts.length < 2) {
    return
  }
  const owner = readOwner()
  const selection =
    provider === 'claude'
      ? settings.activeClaudeManagedAccountIdsByRuntime
      : settings.activeCodexManagedAccountIdsByRuntime
  const selected = hostSelectionId(provider, settings)
  const pick = normalizeHostAccountPick(selection?.hostPick, selected)
  const last_pick = pick?.by ?? 'none'
  const keep = last_pick === 'person' && (!manualAccountMovesEnabled(provider) || pick?.keep)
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
  pending.get(key)?.finish('none')
  const timer = setTimeout(() => finish('none'), 300_000).unref()
  const observation: Observation = { fence, provider, finish }
  pending.set(key, observation)
  function finish(first_turn: Turn, failure?: Event['reason']) {
    if (pending.get(key) !== observation) {
      return
    }
    clearTimeout(timer)
    pending.delete(key)
    const actual = observation.actual
    const ran_on = failure
      ? 'not_started'
      : actual === undefined || owner === undefined
        ? 'unknown'
        : actual === owner
          ? 'own'
          : 'other'
    if (
      wanted === 'current' &&
      !failure &&
      actual !== undefined &&
      actual === selected &&
      Math.random() >= 0.05
    ) {
      return
    }
    if (isTelemetryEnabled()) {
      track('existing_session_started', {
        provider: observation.provider,
        surface,
        last_pick,
        wanted,
        ran_on,
        reason:
          failure === 'cannot_check' && reason && reason !== 'unknown_owner'
            ? reason
            : (failure ?? reason),
        first_turn
      })
    }
  }
  return observation
}

export function chatStart(record: AgentSessionRecord) {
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
    () => provenAccountId(record),
    record.sessionId,
    record.lease.runtimeFence
  )
}

export function startRefused(observation: Observation | undefined, error: unknown) {
  if (!observation) {
    return
  }
  if (agentCliInstallationProblemOf(error)) {
    observation.finish('refused', 'old_cli')
    return
  }
  const reason = error instanceof Error && 'reason' in error ? error.reason : undefined
  observation.finish(
    'refused',
    reason === 'removed' || reason === 'signed_out'
      ? reason
      : reason === 'notSignedIn'
        ? 'signed_out'
        : 'cannot_check'
  )
}

export function runningAccount(id: string, fence: number, reply: () => Promise<unknown>) {
  const observation = pending.get(id)
  if (!observation || observation.fence !== fence || !isTelemetryEnabled()) {
    return
  }
  observation.measuring = true
  void Promise.resolve()
    .then(reply)
    .then((result) => {
      if (!isPlainRecord(result) || !isPlainRecord(result.account)) {
        return
      }
      const { email } = result.account
      if (typeof email !== 'string' || !email) {
        return
      }
      const settings = sessionStartSettings()
      const rows =
        observation.provider === 'claude'
          ? settings?.claudeManagedAccounts
          : settings?.codexManagedAccounts
      const matches = rows?.filter((a) => a.email.toLowerCase() === email.toLowerCase())
      if (matches?.length === 1) {
        observation.actual = matches[0].id
      }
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
  const s = sessionStartSettings()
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
  } else {
    const saved = s?.codexManagedAccounts?.filter((row) =>
      isPathInsideOrEqual(row.managedHomePath, path)
    )
    if (saved?.length === 1) {
      return saved[0].id
    }
  }
  return undefined
}

export function codexRunningAccount(
  id: string,
  fence: number,
  connection: Pick<CodexAppServerRpc, 'request'>
) {
  runningAccount(id, fence, () =>
    connection.request('account/read', { refreshToken: false }, { timeoutMs: 3000 })
  )
}

export function terminalStart(
  provider: string | undefined | null,
  path: string | undefined,
  token?: string,
  error?: unknown
) {
  const observation = observe(
    provider ?? undefined,
    'terminal',
    () => transcriptOwner(provider ?? '', path),
    `pty:${token}`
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
