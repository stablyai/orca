import type { AgentSessionCloseObserver } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop'
import { randomUUID } from 'node:crypto'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type { ProviderProcessCloseOptions } from '../../../provider-process/provider-process-close'
import { providerSpawnedProcessIdentity } from '../../../provider-process/provider-spawned-process-identity'
import { supportsSupervisedProviderChildLocation } from '../../../provider-process/supervised-provider-child-location'
import { providerTimelineSink } from '../../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { StructuredAgentSessionChildWorkProducer } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-subagent-rows'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import * as providerErrors from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { AgentSessionAcquisitionExitUnprovenError } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import type {
  AgentSessionAcquisition,
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionAdapter,
  StructuredAgentSessionLifecycleEvent
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionAtRestCommands } from '../../../native-chat/agent-session-wire/options/structured-agent-session-at-rest-commands'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import type { createZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection'
import {
  createZcodeConversationCopier,
  createZcodeForkForRewind
} from '../conversation/zcode-conversation-copy'
import type { ZcodeStructuredResolvedLaunch } from '../launch/zcode-structured-launch-resolution'
import { runZcodeGenerateText } from '../naming/zcode-naming-run'
import { ZcodeStructuredSession } from './zcode-structured-session'

export type ZcodeStructuredSessionAdapterDeps = {
  resolveLaunch: (input: {
    identity: StructuredAgentSessionAcquireInput['identity']
    spawnToken: string
    accountFence?: StructuredAgentSessionAcquireInput['accountFence']
    targetAccount?: StructuredAgentSessionAcquireInput['targetAccount']
  }) => Promise<ZcodeStructuredResolvedLaunch>
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  resolveEnvironment: () => Promise<Record<string, string>>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  atRestCommands?: StructuredAgentSessionAtRestCommands
  onLifecycle: (event: StructuredAgentSessionLifecycleEvent) => void
  onChildWorkEvidence: (
    sessionId: string,
    evidence: AgentChildWorkEvidence[],
    producer?: StructuredAgentSessionChildWorkProducer
  ) => void
  onDispatchSettledLate: (input: {
    sessionId: string
    clientMessageId: string
    providerIdentity: { provider: 'zcode'; sessionId: string; uuid: string }
  }) => void
  readProcessStartTime?: (pid: number) => Promise<number | null>
  openConnection?: typeof createZcodeAppServerConnection
  logger?: StructuredAgentSessionLogger
}

export class ZcodeStructuredSessionAdapter implements StructuredAgentSessionAdapter {
  private readonly sessions = new Map<string, ZcodeStructuredSession>()
  private readonly acquiring = new Set<string>()
  readonly atRestCommands: StructuredAgentSessionAtRestCommands | undefined
  readonly copyConversation: NonNullable<StructuredAgentSessionAdapter['copyConversation']>
  readonly forkForRewind: NonNullable<StructuredAgentSessionAdapter['forkForRewind']>

  constructor(private readonly deps: ZcodeStructuredSessionAdapterDeps) {
    this.atRestCommands = deps.atRestCommands
    const copyDeps = {
      resolveWorkspacePath: deps.resolveWorkspacePath,
      resolveEnvironment: deps.resolveEnvironment,
      resolveCommandSettings: deps.resolveCommandSettings,
      openConnection: deps.openConnection
    }
    this.copyConversation = createZcodeConversationCopier(copyDeps)
    this.forkForRewind = createZcodeForkForRewind(copyDeps)
  }

  supportsLocation = supportsSupervisedProviderChildLocation

  supportsCreate: NonNullable<StructuredAgentSessionAdapter['supportsCreate']> = (
    location,
    agent
  ) => agent === 'zcode' && this.supportsLocation(location)

  rewindSupport: NonNullable<StructuredAgentSessionAdapter['rewindSupport']> = () => ({
    supported: true
  })

  async acquire(input: StructuredAgentSessionAcquireInput): Promise<AgentSessionAcquisition> {
    const id = input.identity.sessionId
    if (this.acquiring.has(id) || this.sessions.has(id)) {
      throw new providerErrors.AgentSessionPreSpawnError(
        new Error('ZCode session already owns a child')
      )
    }
    this.acquiring.add(id)
    let launch: ZcodeStructuredResolvedLaunch | undefined
    let session: ZcodeStructuredSession | undefined
    try {
      launch = await this.deps.resolveLaunch({
        identity: input.identity,
        spawnToken: input.spawnToken,
        accountFence: input.accountFence,
        targetAccount: input.targetAccount
      })
      if (input.signal?.aborted) {
        throw new providerErrors.AgentSessionPreSpawnError(new Error('ZCode closed while starting'))
      }
      const sink = input.events && providerTimelineSink(input.events)
      if (!sink || !input.events) {
        throw new providerErrors.AgentSessionPreSpawnError(
          new Error('ZCode structured chat requires the shared timeline sink')
        )
      }
      const generation = randomUUID()
      session = new ZcodeStructuredSession(id, input.fence, generation, launch, {
        sink,
        eventSink: input.events,
        logger: this.deps.logger,
        onLifecycle: this.deps.onLifecycle,
        onChildWorkEvidence: this.deps.onChildWorkEvidence,
        onDispatchSettledLate: this.deps.onDispatchSettledLate,
        openConnection: this.deps.openConnection
      })
      this.sessions.set(id, session)

      // Await child spawn before reading pid so supervised bootstrap completes first.
      await session.connection.spawned
      const spawned = providerSpawnedProcessIdentity(
        input,
        'ZCode app-server',
        this.deps.readProcessStartTime
      )
      if (session.connection.pid !== undefined) {
        await spawned.onSpawned(session.connection.pid)
      }
      const processIdentity = await spawned.read(session.connection.pid)

      return {
        process: processIdentity,
        acquisitionGeneration: generation,
        launchAccount: { kind: 'untracked' }
      }
    } catch (error) {
      if (!session) {
        await launch?.release?.().catch(() => undefined)
        throw error instanceof providerErrors.AgentSessionPreSpawnError
          ? error
          : new providerErrors.AgentSessionPreSpawnError(error)
      }
      const closed = await session.forceClose().catch(() => false)
      if (closed) {
        this.sessions.delete(id)
        throw error
      }
      throw new AgentSessionAcquisitionExitUnprovenError(error)
    } finally {
      this.acquiring.delete(id)
    }
  }

  open: StructuredAgentSessionAdapter['open'] = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.generation !== input.acquisitionGeneration) {
      throw new Error(`ZCode session "${input.sessionId}" is not acquired`)
    }
    return session.open(input)
  }

  dispatch: StructuredAgentSessionAdapter['dispatch'] = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.fence !== input.fence) {
      const fact = agentSessionFailureFact('providerRejected', {
        detail: providerDiagnostic('ZCode session is not active', 'person')
      })
      return { state: 'rejected', ...agentSessionFailureWords(fact, { surface: 'rejection' }) }
    }
    return session.dispatch(input)
  }

  cancelTurn: StructuredAgentSessionAdapter['cancelTurn'] = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.fence !== input.fence) {
      return { cancelled: false }
    }
    const liveTurnId = (await input.resolveLiveTurnId?.()) ?? session.openTurnId
    if (input.turnId !== undefined && input.turnId !== liveTurnId) {
      return { cancelled: false, refusal: { turnNotRunning: true } }
    }
    return session.cancelTurn(liveTurnId ?? undefined)
  }

  stopBackgroundTasks: NonNullable<StructuredAgentSessionAdapter['stopBackgroundTasks']> = async (
    input
  ) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.fence !== input.fence) {
      return { cancelled: false }
    }
    return session.stopBackgroundTasks(input.taskIds, input.acknowledge)
  }

  compact: NonNullable<StructuredAgentSessionAdapter['compact']> = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.fence !== input.fence) {
      const fact = agentSessionFailureFact('providerRejected', {
        detail: providerDiagnostic('ZCode session is not active', 'person')
      })
      return { state: 'rejected', ...agentSessionFailureWords(fact, { surface: 'rejection' }) }
    }
    return session.compact(input.command)
  }

  changeThreadGoal: NonNullable<StructuredAgentSessionAdapter['changeThreadGoal']> = async (
    input
  ) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.fence !== input.fence) {
      return { ok: false, rejected: 'ZCode session is not active' }
    }
    return session.changeThreadGoal(input.change, input.signal)
  }

  answerPrompt: StructuredAgentSessionAdapter['answerPrompt'] = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.fence !== input.fence) {
      throw new providerErrors.AgentSessionPromptUnavailableError('ZCode session is not active')
    }
    await session.answerPrompt(input)
  }

  routePromptCancel: NonNullable<StructuredAgentSessionAdapter['routePromptCancel']> = () => ({
    kind: 'dismiss'
  })

  dismissPrompt: NonNullable<StructuredAgentSessionAdapter['dismissPrompt']> = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.fence !== input.fence) {
      throw new providerErrors.AgentSessionPromptUnavailableError('ZCode session is not active')
    }
    await session.dismissPrompt(input)
  }

  setOption: StructuredAgentSessionAdapter['setOption'] = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.fence !== input.fence) {
      throw new Error('ZCode session is not active')
    }
    return session.setOption(input.key, input.value, input.signal)
  }

  canSetOptionWhileIdle: NonNullable<StructuredAgentSessionAdapter['canSetOptionWhileIdle']> = ({
    sessionId,
    key
  }) =>
    this.sessions.has(sessionId) &&
    (key === 'model' || key === 'effort' || key === 'interactionMode' || key === 'permissionMode')

  readOptions: NonNullable<StructuredAgentSessionAdapter['readOptions']> = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.fence !== input.fence || session.rootExited) {
      throw new Error('ZCode session is not active')
    }
    return session.options.liveOptions(session.runningPermissionMode)
  }

  applyPermissionMode: NonNullable<StructuredAgentSessionAdapter['applyPermissionMode']> = async (
    input
  ) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.fence !== input.fence) {
      return
    }
    await session.applyPermissionMode(input.mode)
  }

  runningPermissionMode: NonNullable<StructuredAgentSessionAdapter['runningPermissionMode']> = (
    sessionId
  ) => this.sessions.get(sessionId)?.runningPermissionMode

  readCommands: NonNullable<StructuredAgentSessionAdapter['readCommands']> = (sessionId) =>
    this.sessions.get(sessionId)?.commands

  liveTurnId: NonNullable<StructuredAgentSessionAdapter['liveTurnId']> = (sessionId) =>
    this.sessions.get(sessionId)?.openTurnId

  manageMcp: NonNullable<StructuredAgentSessionAdapter['manageMcp']> = async (
    record,
    operation
  ) => {
    const session = this.sessions.get(record.sessionId)
    if (!session) {
      return { status: 'not-running' }
    }
    return session.manageMcp(operation)
  }

  generateText: NonNullable<StructuredAgentSessionAdapter['generateText']> = async (input) =>
    runZcodeGenerateText({
      prompt: input.prompt,
      model: input.model,
      signal: input.signal,
      shouldExecute: input.shouldExecute,
      resolveEnvironment: this.deps.resolveEnvironment,
      resolveCommandSettings: this.deps.resolveCommandSettings
    })

  hasOwnedAcquisition = (sessionId: string): boolean => this.sessions.has(sessionId)

  releaseAcquisition = (input: { sessionId: string }): Promise<boolean> =>
    this.closeSession(input.sessionId)

  closeSession = async (
    sessionId: string,
    observeClose?: AgentSessionCloseObserver,
    options?: ProviderProcessCloseOptions
  ): Promise<boolean> => {
    const session = this.sessions.get(sessionId)
    if (!session) {
      return true
    }
    const closed = await session.close(options).catch(() => false)
    const result = options?.forMove && session.connection.closeResult
    if (result) {
      observeClose?.({ root: result.root, workload: result.tree ?? 'unverifiable' })
    }
    if (closed && this.sessions.get(sessionId) === session) {
      this.sessions.delete(sessionId)
    }
    return closed
  }

  forceCloseSession = async (sessionId: string): Promise<boolean> => {
    const session = this.sessions.get(sessionId)
    if (!session) {
      return true
    }
    const closed = await session.forceClose().catch(() => false)
    if (closed && this.sessions.get(sessionId) === session) {
      this.sessions.delete(sessionId)
    }
    return closed
  }

  disposeSession = (
    sessionId: string,
    observeClose?: AgentSessionCloseObserver,
    options?: ProviderProcessCloseOptions
  ): Promise<boolean> => this.closeSession(sessionId, observeClose, options)

  acknowledgeSessionRelease = (sessionId: string): void => {
    const session = this.sessions.get(sessionId)
    if (session?.rootExited) {
      this.sessions.delete(sessionId)
    }
  }

  closeAll = async (): Promise<void> => {
    const entries = [...this.sessions.entries()]
    const failedSessionIds: string[] = []
    await Promise.all(
      entries.map(async ([sessionId, session]) => {
        const closed = await session.close({ grace: 'brief' }).catch(() => false)
        if (closed && this.sessions.get(sessionId) === session) {
          this.sessions.delete(sessionId)
        } else if (!closed) {
          failedSessionIds.push(sessionId)
        }
      })
    )
    if (failedSessionIds.length > 0) {
      throw new Error(`Failed to close ZCode session(s): ${failedSessionIds.join(', ')}`)
    }
  }
}
