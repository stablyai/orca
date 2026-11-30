import { realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type {
  AgentSessionExecutionClaim,
  AgentSessionOwnerBinding
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type {
  CodexSessionResumeOwner,
  CodexSessionResumeOwnership
} from '../../../../shared/agent-session/lifecycle/codex-session-resume-ownership'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import { probeCodexThreadWriterLock } from '../shared-store/codex-thread-writer-locks'
import {
  agentSessionOwnerBindingsEqual,
  scopedAgentSessionClaimsEqual
} from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot'

export type CodexSessionResumeInspection = {
  codexHome: string
  providerSession: AgentProviderSessionMetadata
  ownPaneKey?: string
  freshLaunch?: boolean
  adoptingOwner?: AgentSessionOwnerBinding
}

type ResumeProvider = Pick<
  IPtyProvider,
  'listProcesses' | 'providesAgentSessionOwnerListings' | 'handoverIdleCodex'
>
type OwnerProbe =
  | CodexSessionResumeOwnership
  | {
      kind: 'candidate'
      process: PtyProcessInfo
      binding: AgentSessionOwnerBinding
      provider: ResumeProvider
      lock: 'held' | 'idle' | 'unknown'
    }

type Dependencies = {
  getProvider(): ResumeProvider | null
  findPaneOwner(args: CodexSessionResumeInspection): Promise<CodexSessionResumeOwner | null>
  claimFor(
    workspaceId: string,
    providerSession: AgentProviderSessionMetadata,
    codexHome: string
  ): AgentSessionExecutionClaim
  ownerPane(
    owner: CodexSessionResumeOwner
  ): { kind: 'bound'; connected: boolean } | { kind: 'absent' | 'unbound' | 'unknown' }
}

/** Coalesces candidate probes and exact-owner handovers across requesting panes. */
export class CodexSessionResumeCoordinator {
  private readonly inspections = new Map<string, Promise<OwnerProbe>>()
  private readonly handovers = new Map<string, Promise<CodexSessionResumeOwnership>>()

  constructor(private readonly deps: Dependencies) {}

  async inspect(args: CodexSessionResumeInspection): Promise<CodexSessionResumeOwnership> {
    let home: string
    try {
      home = normalizeRuntimePathForComparison(await realpath(args.codexHome))
    } catch {
      return { kind: 'blocked', reason: 'unknown' }
    }
    const canonical = { ...args, codexHome: home }
    const pane = await this.deps.findPaneOwner(canonical)
    if (pane) {
      return { kind: 'existing', owner: pane }
    }
    const key = JSON.stringify([home, args.providerSession.id])
    const probeKey = JSON.stringify([key, Boolean(args.adoptingOwner)])
    let pending = this.inspections.get(probeKey)
    if (!pending) {
      pending = this.probeOwner(canonical).catch(
        () => ({ kind: 'blocked', reason: 'unknown' }) as const
      )
      this.inspections.set(probeKey, pending)
    }
    let result: OwnerProbe
    try {
      result = await pending
    } finally {
      if (this.inspections.get(probeKey) === pending) {
        this.inspections.delete(probeKey)
      }
    }
    if (result.kind !== 'candidate') {
      return result
    }
    const { process, binding, provider, lock } = result
    const paneKey = `${binding.surface.tabId}:${binding.surface.leafId}`
    const owner: CodexSessionResumeOwner = {
      executionHostId: 'local',
      workspaceId: binding.surface.worktreeId,
      paneKey,
      ptyId: process.id
    }
    if (process.exiting || !process.incarnationId) {
      return { kind: 'blocked', reason: 'unknown', owner }
    }
    const paneState = this.deps.ownerPane(owner)
    if (paneState.kind === 'bound' || paneState.kind === 'unbound') {
      if (
        args.adoptingOwner &&
        agentSessionOwnerBindingsEqual(args.adoptingOwner, binding) &&
        provider.providesAgentSessionOwnerListings?.(process.id) === true &&
        args.ownPaneKey === paneKey
      ) {
        return { kind: 'ready' }
      }
      return paneState.kind === 'bound' && paneState.connected
        ? { kind: 'existing', owner }
        : { kind: 'blocked', reason: 'unknown', owner }
    }
    if (paneState.kind === 'unknown') {
      return { kind: 'blocked', reason: 'unknown', owner }
    }
    if (lock === 'unknown') {
      return { kind: 'blocked', reason: 'unknown', owner }
    }
    if (!args.freshLaunch && provider.providesAgentSessionOwnerListings?.(process.id) === true) {
      return { kind: 'ready' }
    }
    if (!provider.handoverIdleCodex || !args.providerSession.transcriptPath) {
      return { kind: 'blocked', reason: 'unknown', owner }
    }
    const active = this.handovers.get(key)
    if (active) {
      return active
    }
    const handover = provider
      .handoverIdleCodex({
        sessionId: process.id,
        expectedIncarnationId: process.incarnationId,
        expectedClaimGeneration: binding.generation,
        operationId: randomUUID(),
        claim: binding.claim,
        identity: {
          codexHome: home,
          providerSessionId: args.providerSession.id,
          transcriptPath: args.providerSession.transcriptPath
        }
      })
      .then((answer): CodexSessionResumeOwnership =>
        answer.kind === 'released'
          ? { kind: 'ready' }
          : {
              kind: 'blocked',
              reason: answer.reason === 'attached' ? 'busy' : answer.reason,
              owner
            }
      )
      .catch(() => ({ kind: 'blocked', reason: 'unknown', owner }) as const)
    this.handovers.set(key, handover)
    try {
      return await handover
    } finally {
      if (this.handovers.get(key) === handover) {
        this.handovers.delete(key)
      }
    }
  }

  private async probeOwner(args: CodexSessionResumeInspection): Promise<OwnerProbe> {
    const lock = await probeCodexThreadWriterLock(args.codexHome, args.providerSession.id)
    if (lock === 'idle' && !args.adoptingOwner) {
      return { kind: 'ready' }
    }
    if (lock === 'unknown' && !args.adoptingOwner) {
      return { kind: 'blocked', reason: 'unknown' }
    }
    const provider = this.deps.getProvider()
    if (!provider) {
      return { kind: 'blocked', reason: 'unknown' }
    }
    const processes = await provider.listProcesses({ deadlineMs: Date.now() + 5_000 })
    const matches: { process: (typeof processes)[number]; binding: AgentSessionOwnerBinding }[] = []
    for (const process of processes) {
      for (const binding of process.agentSessionOwners ?? []) {
        if (
          binding.claim.agent !== 'codex' ||
          binding.ptyId !== process.id ||
          binding.phase !== 'live'
        ) {
          continue
        }
        const expected = this.deps.claimFor(
          binding.surface.worktreeId,
          args.providerSession,
          args.codexHome
        )
        if (scopedAgentSessionClaimsEqual(binding.claim, expected)) {
          matches.push({ process, binding })
        }
      }
    }
    if (matches.length === 0) {
      if (lock === 'idle') {
        return { kind: 'ready' }
      }
      return {
        kind: 'blocked',
        reason:
          lock === 'unknown' ||
          processes.some(
            (process) => provider.providesAgentSessionOwnerListings?.(process.id) !== true
          )
            ? 'unknown'
            : 'external'
      }
    }
    if (matches.length !== 1) {
      return { kind: 'blocked', reason: 'unknown' }
    }
    const match = matches[0]
    return match
      ? { kind: 'candidate', ...match, provider, lock }
      : { kind: 'blocked', reason: 'unknown' }
  }
}
