import type { ClaudePermissionHolds } from './claude-permission-hook-hold'
import { isLocalHookConnectionId } from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { clearAllListenerCaches } from '../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { parseFormEncodedBody } from '../../../shared/agent-hook-listener/request-body'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { EnrichedAgentHookEventPayload } from './server-types'
import { cliWriterTopology, type CliWriterObservation } from './cli-writer-observation'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ParsedAgentStatusPayload } from '../../../shared/agent-status/contracts/agent-status-types'
import {
  isSameAgentProcess,
  type AgentProcessVerdict
} from '../../../shared/agent-status/process/agent-process-presence'
import { probeAgentProcessPresence } from '../../../shared/agent-status/process/agent-process-presence-probe'
import { readHostAgentProcess } from './windows-hook-agent-process'
import { followPaneClaudeContinuation } from './server-claude-continuation'
import { AgentHookServerLifecycle } from './server-lifecycle'

export class AgentHookServer extends AgentHookServerLifecycle {
  readLocalWorkerTurn(paneKey: string): EnrichedAgentHookEventPayload | null {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main admits enriched legacy rows; the shared view declares their base event type.
    const row = this.state.lastStatusByPaneKey.get(paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    return this.statusHooksEnabled &&
      row?.connectionId === null &&
      row.hostTurn &&
      row.launchToken &&
      !row.isReplay &&
      !row.providerSessionOnly &&
      !row.restoredUnconfirmed &&
      !row.structuredHost &&
      row.executionHost !== 'shared'
      ? row
      : null
  }

  private readonly presenceChecks = new WeakMap<
    AgentHookEventPayload,
    {
      token: string
      statusHookGeneration: number
      promise: Promise<AgentProcessVerdict | null>
    }
  >()
  private readonly continuationChecks = new WeakMap<
    AgentHookEventPayload,
    { token: string; generation: number; promise: Promise<AgentProcessVerdict | null> }
  >()

  /** The runtime that answers workers' Claude PermissionRequests; null passes them all. */
  setClaudePermissionHolds(holds: ClaudePermissionHolds | null): void {
    this.claudePermissionHooks.set(holds)
  }

  /** Issue pane-root bindings for a relay's request on the link generation current when it
   *  asked; a link restart during the read issues nothing. */
  relayPaneRootIssuer(
    connectionId: string
  ): (paneKey: string, incarnation: string, isCurrent: () => boolean) => string | undefined {
    const generation = this.relaySessions.generation(connectionId)
    return (paneKey, incarnation, isCurrent) =>
      this.relaySessions.issuePaneRoot(connectionId, generation, paneKey, incarnation, isCurrent)
  }

  /** A hook proves its sender alive; only another process can challenge the owner. */
  checkAgentPresenceAfterHook(event: AgentHookEventPayload, row: AgentHookEventPayload): void {
    const sender = event.agentPresence?.process
    const owner = row.agentPresence
    if (sender && owner?.process && !owner.ended && !isSameAgentProcess(sender, owner.process)) {
      const paneKey = this.resolvePaneKeyAlias(row.paneKey)
      const challenges = this.ownerChallengesByLiveSender
      challenges.set(paneKey, (challenges.get(paneKey) ?? 0) + 1)
      void this.checkAgentPresence(paneKey).finally(() => {
        const remaining = (challenges.get(paneKey) ?? 1) - 1
        if (remaining > 0) {
          challenges.set(paneKey, remaining)
        } else {
          challenges.delete(paneKey)
        }
      })
    }
  }

  // A live sender means the owner's exit cannot establish pane exit.
  private readonly ownerChallengesByLiveSender = new Map<string, number>()

  /** Pin inspection to this row so a replacement owner cannot become its subject. */
  readCliWriterObservation(expected: AgentStatusIpcPayload): CliWriterObservation | null {
    const resolved = this.resolvePaneKeyAlias(expected.paneKey)
    const row = this.state.lastStatusByPaneKey.get(resolved)
    if (
      !row ||
      row.connectionId !== null ||
      row.worktreeId !== expected.worktreeId ||
      row.providerSession?.id !== expected.providerSession?.id ||
      row.payload.agentType !== expected.agentType ||
      !('receivedAt' in row) ||
      row.receivedAt !== expected.receivedAt
    ) {
      return null
    }
    const token = this.token
    const generation = this.statusHookGeneration
    const presence = row.agentPresence
    return {
      current: () =>
        this.statusHooksEnabled &&
        this.token === token &&
        this.statusHookGeneration === generation &&
        this.state.lastStatusByPaneKey.get(resolved) === row &&
        row.agentPresence === presence,
      // An agent that reported its own end holds nothing, even while its process winds down.
      presence: () =>
        presence?.ended
          ? Promise.resolve('exited')
          : presence?.process
            ? probeAgentProcessPresence(presence.process, readHostAgentProcess)
            : Promise.resolve(null),
      topology: cliWriterTopology(row)
    }
  }

  /** A sleep settles every pane's exit proofs together, so their fresh process-table reads
   *  coalesce into one; the capture's own presence reads then find them answered. */
  async settleExitProofForSleep(paneKey: string): Promise<null> {
    const resolved = this.resolvePaneKeyAlias(paneKey)
    if (!this.forgetUnowedExitProof(resolved)) {
      await this.unprovenExits.settled(resolved, true)
    }
    return null
  }

  /** A pane's agent that now reports a process its presence probe can check, became a shared
   *  host's, or already ended is owed no shell proof. Only a local row's process is probed; a WSL
   *  guest's PID is not main's to check. */
  private exitProofOwed(resolved: string): boolean {
    const identity = this.paneAgentIdentity(resolved)
    return (
      identity?.ended === false &&
      identity.executionHost !== 'shared' &&
      !(
        this.state.lastStatusByPaneKey.get(resolved)?.connectionId === null &&
        this.hasVerifiableAgentProcess(resolved)
      )
    )
  }

  private forgetUnowedExitProof(resolved: string): boolean {
    if (!this.unprovenExits.has(resolved) || this.exitProofOwed(resolved)) {
      return false
    }
    this.unprovenExits.forget(resolved)
    return true
  }

  /** Include retained exits proven at or after `exitedSince`. */
  async checkAgentPresenceSince(
    paneKey: string,
    exitedSince: number
  ): Promise<AgentProcessVerdict | null> {
    // A quit whose shell-alone proof is still running must be read as that proof decides.
    await this.unprovenExits.settled(this.resolvePaneKeyAlias(paneKey))
    const verdict = await this.checkAgentPresence(paneKey)
    // A replaced owner's probe result counts only if its exit was retained.
    if (verdict !== null && verdict !== 'exited') {
      return verdict
    }
    // Why: a hook still deciding whether it succeeds the owner may yet occupy the pane; its
    // admission forgets the exit, its refusal leaves the exit to answer.
    if (this.undecidedOwnerChallenges.has(this.resolvePaneKeyAlias(paneKey))) {
      return 'unverifiable'
    }
    const exit =
      this.agentExitedAtByPaneKey.get(this.resolvePaneKeyAlias(paneKey)) ??
      this.agentExitedAtByPaneKey.get(paneKey)
    return exit !== undefined && exit.at >= exitedSince ? 'exited' : null
  }

  /** A prompt's mark with no launch held: an agent typed there, or one an earlier mark left
   *  unproven, may have ended. Only a hook row or a tracked pane can hold one, so the mark of a
   *  plain shell, which lands on every prompt, skips the saved-record read. */
  protected noticeLaunchlessCommandMark(resolved: string): void {
    const row = this.state.lastStatusByPaneKey.get(resolved)
    if (!this.unprovenExits.has(resolved) && !row) {
      return
    }
    if (!this.exitProofOwed(resolved)) {
      this.unprovenExits.forget(resolved)
      return
    }
    // Main retired a local pane's record when its shell came back; a POSIX host now proves that,
    // and Windows and WSL, which give no proof, let the mark stand. SSH retires it in the window.
    this.unprovenExits.onCommandFinished(resolved, isLocalHookConnectionId(row?.connectionId))
  }

  checkAgentPresence(paneKey: string): Promise<AgentProcessVerdict | null> {
    const resolved = this.resolvePaneKeyAlias(paneKey)
    const row = this.state.lastStatusByPaneKey.get(resolved)
    if (!row) {
      return Promise.resolve(null)
    }
    const token = this.token
    const generation = this.statusHookGeneration
    const pending = this.continuationChecks.get(row)
    if (pending?.token === token && pending.generation === generation) {
      return pending.promise
    }
    const promise = followPaneClaudeContinuation(
      this.claudeContinuations,
      this.state.lastStatusByPaneKey,
      resolved,
      () =>
        this.statusHooksEnabled && this.token === token && this.statusHookGeneration === generation,
      (event) => this.applyNormalizedStatus(event, undefined, 'process')
    )
      .then(() => {
        if (
          !this.statusHooksEnabled ||
          this.token !== token ||
          this.statusHookGeneration !== generation
        ) {
          return null
        }
        return this.probePaneAgentPresence(resolved)
      })
      .finally(() => {
        if (this.continuationChecks.get(row)?.promise === promise) {
          this.continuationChecks.delete(row)
        }
      })
    this.continuationChecks.set(row, { token, generation, promise })
    return promise
  }

  private probePaneAgentPresence(resolved: string): Promise<AgentProcessVerdict | null> {
    const row = this.state.lastStatusByPaneKey.get(resolved)
    if (!row?.agentPresence?.process || row.agentPresence.ended) {
      return Promise.resolve(null)
    }
    if (row.connectionId !== null) {
      return Promise.resolve('unverifiable')
    }
    const token = this.token
    const statusHookGeneration = this.statusHookGeneration
    const pending = this.presenceChecks.get(row)
    if (pending?.token === token && pending.statusHookGeneration === statusHookGeneration) {
      return pending.promise
    }
    const presence = row.agentPresence
    let suspended: boolean | undefined
    const check = probeAgentProcessPresence(
      presence.process,
      readHostAgentProcess,
      undefined,
      (observed) => {
        suspended = observed
      }
    )
      .then((verdict) => {
        if (
          !this.statusHooksEnabled ||
          this.token !== token ||
          this.statusHookGeneration !== statusHookGeneration ||
          this.state.lastStatusByPaneKey.get(resolved) !== row ||
          row.agentPresence !== presence
        ) {
          return 'unverifiable' as const
        }
        if (verdict === 'exited') {
          this.reconcileEndedProcessForPaneKeys([resolved], {
            preserveResumeIdentity: true,
            endedPresence: { ...presence, ended: true }
          })
          if (this.ownerChallengesByLiveSender.has(resolved)) {
            this.forgetAgentExit(resolved)
          }
        } else if ((suspended === true) !== (presence.suspended === true)) {
          const { suspended: _suspended, ...unsuspended } = presence
          this.applyNormalizedStatus({
            ...row,
            isReplay: undefined,
            hookEventName: undefined,
            hasExplicitPrompt: undefined,
            agentPresence: suspended ? { ...unsuspended, suspended: true } : unsuspended
          })
        }
        return verdict
      })
      .finally(() => {
        if (this.presenceChecks.get(row)?.promise === check) {
          this.presenceChecks.delete(row)
        }
      })
    this.presenceChecks.set(row, { token, statusHookGeneration, promise: check })
    return check
  }

  /** The last report of this pane's local agent, restored from disk or replayed from the offline
   *  spool. A report naming its process counts only while that process runs. */
  async readRestoredAgentStatus(
    paneKey: string
  ): Promise<Pick<ParsedAgentStatusPayload, 'state' | 'mainAgent' | 'sessionBoundary'> | null> {
    if (!this.statusHooksEnabled) {
      return null
    }
    const generation = this.statusHookGeneration
    await this.initializeStatusHookOwner()
    const resolved = this.resolvePaneKeyAlias(paneKey)
    const row = this.state.lastStatusByPaneKey.get(resolved)
    // A terminal report after an exit keeps the retired record only as metadata, not as its author.
    const retired = row?.agentPresence?.ended === true
    if (!row || row.connectionId !== null || (retired && row.providerSessionOnly)) {
      return null
    }
    if (
      !retired &&
      row.agentPresence?.process &&
      (await this.checkAgentPresence(resolved)) !== 'live'
    ) {
      return null
    }
    // Each await may have seen hooks turned off or a newer report replace this one.
    return this.statusHookGeneration === generation &&
      this.state.lastStatusByPaneKey.get(resolved) === row
      ? row.payload
      : null
  }
}

export const agentHookServer = new AgentHookServer()

export const _internals = {
  // Bind normalization to singleton state so tests exercise its caches.
  normalizeHookPayload: (
    source: AgentHookSource,
    body: unknown,
    expectedEnv: string
  ): AgentHookEventPayload | null =>
    normalizeHookPayload(agentHookServer._getStateForTests(), source, body, expectedEnv),
  parseFormEncodedBody,
  resetCachesForTests: (): void => {
    clearAllListenerCaches(agentHookServer._getStateForTests())
    agentHookServer._resetCanonicalStatusForTests()
    agentHookServer._resetRowOwnershipForTests()
    agentHookServer._resetPromptSentDedupeForTests()
    agentHookServer._resetConnectionTimestampWatermarksForTests()
  }
}
