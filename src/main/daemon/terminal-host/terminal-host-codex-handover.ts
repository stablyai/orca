import { codexHandoverComposerReady } from './codex-handover-screen'
import type { TerminalHostAgentSessionGenerations } from './terminal-host-agent-session-generations'
import { realpath } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import type { ClaimedAgentPtyOwnerRegistry } from '../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import { probeCodexThreadWriterLock } from '../../codex/history/shared-store/codex-thread-writer-locks'
import {
  readProcessStartTimeMs,
  probeAgentSessionProcessIdentity
} from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import {
  codexHandoverTranscriptUnchanged,
  readCodexHandoverTranscript
} from './codex-handover-transcript'
import { isSameForegroundAgent } from './foreground-agent-identity-check'
import type { TerminalHostProcessInspection } from './terminal-host-process-inspection'
import type { Session } from '../sessions/session'
import {
  reserveSessionIdleHandover,
  releaseSessionIdleHandover
} from '../sessions/session-idle-handover'
import {
  isCodexSessionHandoverIdentity,
  isCodexSessionHandoverRequest,
  type CodexSessionHandoverIdentity,
  type CodexSessionHandoverRequest,
  type CodexSessionHandoverResult
} from '../protocol/daemon-codex-handover'

const launchIdentities = new WeakMap<Session, CodexSessionHandoverIdentity>()

export function recordCodexSessionHandoverIdentity(
  session: Session,
  identity: CodexSessionHandoverIdentity | undefined,
  claimed: boolean
): void {
  if (
    claimed &&
    session.launchAgent === 'codex' &&
    !session.wslDistro &&
    isCodexSessionHandoverIdentity(identity)
  ) {
    launchIdentities.set(session, { ...identity })
  }
}

export function codexSessionHandoverIdentity(
  session: Session
): CodexSessionHandoverIdentity | undefined {
  const identity = launchIdentities.get(session)
  return identity && { ...identity }
}

const blocked = (
  reason: Extract<CodexSessionHandoverResult, { kind: 'blocked' }>['reason']
): CodexSessionHandoverResult => ({ kind: 'blocked', reason })

export class TerminalHostCodexHandover {
  private readonly operations = new Map<
    string,
    { fingerprint: string; result: Promise<CodexSessionHandoverResult> }
  >()

  constructor(
    private readonly deps: {
      sessions: ReadonlyMap<string, Session>
      pendingCreations: ReadonlyMap<string, unknown>
      owners: ClaimedAgentPtyOwnerRegistry
      inspect(sessionId: string, incarnationId: string): Promise<TerminalHostProcessInspection>
      generations: TerminalHostAgentSessionGenerations
    }
  ) {}

  handover(
    request: CodexSessionHandoverRequest,
    connected: () => boolean
  ): Promise<CodexSessionHandoverResult> {
    if (!isCodexSessionHandoverRequest(request)) {
      return Promise.resolve(blocked('unknown'))
    }
    const fingerprint = JSON.stringify(request)
    const previous = this.operations.get(request.operationId)
    if (previous) {
      return previous.fingerprint === fingerprint
        ? previous.result
        : Promise.resolve(blocked('unknown'))
    }
    if (this.operations.size >= 1024) {
      return Promise.resolve(blocked('unknown'))
    }
    const result = this.perform(
      { ...request, claim: { ...request.claim }, identity: { ...request.identity } },
      connected
    )
    this.operations.set(request.operationId, { fingerprint, result })
    return result
  }

  private async perform(
    request: CodexSessionHandoverRequest,
    connected: () => boolean
  ): Promise<CodexSessionHandoverResult> {
    const session = this.deps.sessions.get(request.sessionId)
    const identity = session && launchIdentities.get(session)
    const owns = () => {
      const owner = this.deps.owners.find(request.claim)
      return (
        owner?.ptyId === request.sessionId && owner.generation === request.expectedClaimGeneration
      )
    }
    if (
      !session ||
      !identity ||
      session.incarnationId !== request.expectedIncarnationId ||
      !owns() ||
      this.deps.pendingCreations.has(request.sessionId)
    ) {
      return blocked('unknown')
    }
    if (session.hasAttachedClients) {
      return blocked('attached')
    }
    const reservation = reserveSessionIdleHandover(session)
    if (!reservation) {
      return blocked('busy')
    }
    const controller = new AbortController()
    const deadline = Date.now() + 10_000
    const timer = setTimeout(() => controller.abort(), 10_000)
    const valid = () =>
      !controller.signal.aborted &&
      Date.now() < deadline &&
      connected() &&
      this.deps.sessions.get(request.sessionId) === session &&
      session.isAlive &&
      !session.isTerminating &&
      !session.hasAttachedClients &&
      !session.startupInputQueued() &&
      owns()
    try {
      const work = (async () => {
        const [capturedHome, requestedHome] = await Promise.all([
          realpath(identity.codexHome),
          realpath(request.identity.codexHome)
        ])
        if (
          !valid() ||
          capturedHome !== requestedHome ||
          identity.providerSessionId !== request.identity.providerSessionId
        ) {
          return blocked('unknown')
        }
        return this.proveAndQuit(session, identity, reservation, controller.signal, valid, deadline)
      })()
      const timedOut = new Promise<CodexSessionHandoverResult>((resolve) =>
        controller.signal.addEventListener('abort', () => resolve(blocked('release_timeout')), {
          once: true
        })
      )
      const result = await Promise.race([work, timedOut])
      if (result.kind === 'released') {
        this.deps.owners.release(request.sessionId, request.expectedClaimGeneration)
        this.deps.generations.forget(request.sessionId, request.expectedClaimGeneration)
      }
      return result
    } catch {
      return blocked('unknown')
    } finally {
      controller.abort()
      clearTimeout(timer)
      releaseSessionIdleHandover(session, reservation)
    }
  }

  private async proveAndQuit(
    session: Session,
    identity: CodexSessionHandoverIdentity,
    reservation: symbol,
    signal: AbortSignal,
    valid: () => boolean,
    deadline: number
  ): Promise<CodexSessionHandoverResult> {
    await session.settleShellOwnershipConfirmation()
    const activity = [session.outputChunks, session.inputWrites]
    const quiet = () => activity[0] === session.outputChunks && activity[1] === session.inputWrites
    if (!valid() || !codexHandoverComposerReady(session)) {
      return blocked('busy')
    }
    const transcript = await readCodexHandoverTranscript(identity, signal)
    if (typeof transcript === 'string') {
      return blocked(transcript)
    }
    const inspection = await this.deps.inspect(session.sessionId, session.incarnationId)
    const evidence = inspection.foregroundProcessEvidence
    if (
      evidence?.verdict !== 'live' ||
      evidence.fence.platform !== 'posix' ||
      !evidence.fence.process ||
      recognizeAgentProcess(evidence.processName ?? '')?.agent !== 'codex'
    ) {
      return blocked('unknown')
    }
    const foreground = { ...evidence.fence.process, processName: evidence.processName ?? 'codex' }
    const startTime = await readProcessStartTimeMs(foreground.pid)
    if (startTime === null || !(await isSameForegroundAgent(foreground.pid, foreground))) {
      return blocked('unknown')
    }
    if (
      !(await codexHandoverTranscriptUnchanged(transcript)) ||
      !valid() ||
      !quiet() ||
      session.readForegroundGroup() !== evidence.fence.foregroundPgid ||
      !codexHandoverComposerReady(session)
    ) {
      return blocked('busy')
    }
    session.writeIdleHandoverQuit(reservation)
    const inputWrites = session.inputWrites
    await delay(300, undefined, { signal })
    const outputChunks = session.outputChunks
    if (
      !(await isSameForegroundAgent(foreground.pid, foreground)) ||
      !(await codexHandoverTranscriptUnchanged(transcript)) ||
      !valid() ||
      session.inputWrites !== inputWrites ||
      session.readForegroundGroup() !== evidence.fence.foregroundPgid ||
      session.outputChunks !== outputChunks ||
      !codexHandoverComposerReady(session, '/quit')
    ) {
      return blocked('unknown')
    }
    session.writeIdleHandoverQuit(reservation, true)
    while (Date.now() < deadline && !signal.aborted) {
      const observed = await probeAgentSessionProcessIdentity({
        identity: {
          hostId: 'local',
          pid: foreground.pid,
          processStartTimeMs: startTime,
          spawnToken: ''
        }
      })
      if (observed.outcome === 'pid-absent' || observed.outcome === 'identity-mismatch') {
        const lock = await probeCodexThreadWriterLock(
          identity.codexHome,
          identity.providerSessionId
        )
        if (signal.aborted) {
          return blocked('release_timeout')
        }
        if (lock === 'idle') {
          return { kind: 'released' }
        }
        if (lock === 'unknown') {
          return blocked('unknown')
        }
      }
      await delay(Math.min(100, Math.max(1, deadline - Date.now())), undefined, { signal })
    }
    return blocked('release_timeout')
  }
}

export function createTerminalHostCodexHandover(
  deps: ConstructorParameters<typeof TerminalHostCodexHandover>[0]
) {
  const coordinator = new TerminalHostCodexHandover(deps)
  return (request: CodexSessionHandoverRequest, connected: () => boolean = () => true) =>
    coordinator.handover(request, connected)
}
