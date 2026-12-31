// StructuredAgentSessionAdapter implementation for Muse Code over native MSP (`muse serve`).

import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionBackgroundTaskStops } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import { agentConversationCopyRefusal } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import { providerTimelineKeyPart } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import * as providerErrors from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type {
  AgentSessionAcquisition,
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionAdapter
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionAtRestCommands } from '../../native-chat/agent-session-wire/options/structured-agent-session-at-rest-commands'
import type { StructuredAgentCommandSettings } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { providerSpawnedProcessIdentity } from '../../provider-process/provider-spawned-process-identity'
import { supportsSupervisedProviderChildLocation } from '../../provider-process/supervised-provider-child-location'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { StdioMspConnection, type MspConnection } from './msp-connection'
import { changeMuseMspThreadGoal } from './msp-goals'
import {
  resolveMuseAccountDir,
  resolveMuseMspInvocation,
  type MuseMspResolvedLaunch
} from './msp-launch'
import { listMuseMspMcpServers, runMuseMspMcpOperation } from './msp-mcp'
import { isMspRecord, mintMspCommandId, mspSessionResumeResultSchema } from './msp-protocol'
import { MuseMspSession, type MuseMspSessionDeps } from './msp-session'
import { museResumeCursor } from './msp-session-lifecycle'

const GENERATE_TEXT_TIMEOUT_MS = 45_000
const FORK_TIMEOUT_MS = 30_000

function resolveMuseForkTurnId(providerSessionId: string, turnId?: string): string | null {
  const raw = turnId?.trim()
  if (!raw || raw.startsWith('m:')) {
    return null
  }
  if (!raw.startsWith('p:')) {
    return raw
  }
  const [, namespace, encoded, extra] = raw.split(':')
  if (
    extra !== undefined ||
    namespace !== providerTimelineKeyPart(providerSessionId) ||
    !encoded ||
    encoded.includes('#')
  ) {
    return null
  }
  try {
    return decodeURIComponent(encoded).trim() || null
  } catch {
    return null
  }
}

type MuseMspSessionAdapterDeps = MuseMspSessionDeps & {
  resolveLaunch: (input: {
    identity: StructuredAgentSessionAcquireInput['identity']
    spawnToken: string
    permissionMode?: StructuredAgentSessionAcquireInput['permissionMode']
    accountFence?: StructuredAgentSessionAcquireInput['accountFence']
    targetAccount?: StructuredAgentSessionAcquireInput['targetAccount']
  }) => Promise<MuseMspResolvedLaunch>
  resolveEnvironment: () => Promise<NodeJS.ProcessEnv>
  resolveCommandSettings?: () => StructuredAgentCommandSettings
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  readProcessStartTime?: (pid: number) => Promise<number | null>
  atRestCommands?: StructuredAgentSessionAtRestCommands
}

export class MuseMspSessionAdapter implements StructuredAgentSessionAdapter {
  private readonly sessions = new Map<string, MuseMspSession>()
  private readonly acquiring = new Set<string>()
  readonly atRestCommands: StructuredAgentSessionAtRestCommands | undefined

  constructor(private readonly deps: MuseMspSessionAdapterDeps) {
    this.atRestCommands = deps.atRestCommands
  }

  supportsLocation = supportsSupervisedProviderChildLocation

  supportsCreate: NonNullable<StructuredAgentSessionAdapter['supportsCreate']> = (
    location,
    agent
  ) => agent === 'muse' && this.supportsLocation(location)

  async acquire(input: StructuredAgentSessionAcquireInput): Promise<AgentSessionAcquisition> {
    const id = input.identity.sessionId
    if (this.acquiring.has(id) || this.sessions.has(id)) {
      throw new providerErrors.AgentSessionPreSpawnError(
        new Error('Muse MSP session already owns a child')
      )
    }
    this.acquiring.add(id)
    let session: MuseMspSession | undefined
    try {
      input.signal?.throwIfAborted()
      const launch = await this.deps.resolveLaunch({
        identity: input.identity,
        spawnToken: input.spawnToken,
        ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
        ...(input.accountFence !== undefined ? { accountFence: input.accountFence } : {}),
        ...(input.targetAccount ? { targetAccount: input.targetAccount } : {})
      })
      input.signal?.throwIfAborted()
      const generation = randomUUID()
      const spawnedIdentity = providerSpawnedProcessIdentity(
        input,
        'Muse MSP',
        this.deps.readProcessStartTime
      )
      session = new MuseMspSession(input, generation, launch, this.deps)
      this.sessions.set(id, session)
      await session.connection.spawned
      const pid = session.connection.pid
      if (pid !== undefined) {
        await spawnedIdentity.onSpawned(pid)
      }
      const processIdentity = await spawnedIdentity.read(pid)
      if (session.connection.closed) {
        throw new Error('Muse serve exited while starting')
      }
      return {
        process: processIdentity,
        acquisitionGeneration: generation,
        launchAccount: { kind: 'untracked' }
      }
    } catch (error) {
      if (session) {
        this.sessions.delete(id)
        await session.close(false).catch(() => undefined)
      }
      throw error instanceof providerErrors.AgentSessionPreSpawnError
        ? error
        : new providerErrors.AgentSessionPreSpawnError(error)
    } finally {
      this.acquiring.delete(id)
    }
  }

  open: NonNullable<StructuredAgentSessionAdapter['open']> = async (input) => {
    const session = this.requireSession(input.sessionId, input.fence)
    return session.open({
      signal: input.signal,
      permissionMode: input.permissionMode,
      onStartingMcpServers: input.onStartingMcpServers
    })
  }

  dispatch: StructuredAgentSessionAdapter['dispatch'] = async (input) => {
    const session = this.requireSession(input.sessionId, input.fence)
    return session.dispatch(input)
  }

  compact: NonNullable<StructuredAgentSessionAdapter['compact']> = async (input) => {
    const session = this.requireSession(input.sessionId, input.fence)
    return session.compact(input.command)
  }

  cancelTurn: StructuredAgentSessionAdapter['cancelTurn'] = async (input) => {
    const session = this.sessions.get(input.sessionId)
    if (!session || session.input.fence !== input.fence) {
      return { cancelled: false }
    }
    const turnId = (await input.resolveLiveTurnId?.()) ?? session.liveTurnId ?? input.turnId
    if (!turnId) {
      return {
        cancelled: false,
        refusal: session.heldSends.size > 0 ? { turnMayOpen: true } : { turnNotRunning: true }
      }
    }
    const cancelled = await session.interruptTurn(turnId)
    return cancelled ? { cancelled: true, turnId } : { cancelled: false, refusal: {} }
  }

  supportsTurnInterrupt = (): boolean => true

  interruptTurn: NonNullable<StructuredAgentSessionAdapter['interruptTurn']> = async (input) => {
    const session = this.requireSession(input.sessionId, input.fence)
    const cancelled = await session.interruptTurn(input.turnId)
    return cancelled ? { cancelled: true, turnId: input.turnId } : { cancelled: false, refusal: {} }
  }

  routePromptCancel = (): { kind: 'dismiss' } => ({ kind: 'dismiss' })

  answerPrompt: StructuredAgentSessionAdapter['answerPrompt'] = async (input) => {
    await this.requirePromptSession(input.sessionId, input.fence, input.itemId).answerPrompt(input)
  }

  dismissPrompt: NonNullable<StructuredAgentSessionAdapter['dismissPrompt']> = async (input) => {
    await this.requirePromptSession(input.sessionId, input.fence, input.itemId).dismissPrompt(input)
  }

  setOption: StructuredAgentSessionAdapter['setOption'] = (input) => {
    const session = this.requireSession(input.sessionId, input.fence)
    return session.setOption(input.key, input.value, input.signal)
  }

  canSetOptionWhileIdle = (): boolean => true

  readOptions: NonNullable<StructuredAgentSessionAdapter['readOptions']> = async (input) => {
    const session = this.requireSession(input.sessionId, input.fence)
    return session.readOptions()
  }

  permissionModeRequiresAcquisition: NonNullable<
    StructuredAgentSessionAdapter['permissionModeRequiresAcquisition']
  > = (sessionId, mode) => {
    const session = this.sessions.get(sessionId)
    if (!session) {
      return false
    }
    return session.requiresPermissionAcquisition(mode)
  }

  applyPermissionMode: NonNullable<StructuredAgentSessionAdapter['applyPermissionMode']> = async (
    input
  ) => {
    const session = this.requireSession(input.sessionId, input.fence)
    await session.applyPermissionMode(input.mode)
  }

  runningPermissionMode = (sessionId: string) => this.sessions.get(sessionId)?.permissionMode
  permissionReplacementUnverifiable = (sessionId: string): boolean =>
    this.sessions.get(sessionId)?.permissionReplacementUnverifiable ?? false

  changeThreadGoal: NonNullable<StructuredAgentSessionAdapter['changeThreadGoal']> = async (
    input
  ) => {
    const session = this.requireSession(input.sessionId, input.fence)
    if (!session.mspSessionId) {
      return { ok: false, rejected: 'Muse session is not open' }
    }
    return changeMuseMspThreadGoal({
      connection: session.connection,
      sessionId: session.mspSessionId,
      change: input.change,
      signal: input.signal
    })
  }

  stopBackgroundTasks: NonNullable<StructuredAgentSessionAdapter['stopBackgroundTasks']> = async (
    input
  ) => {
    const session = this.requireSession(input.sessionId, input.fence)
    return session.stopBackgroundTasks(input.taskIds)
  }

  backgroundTaskStops = (sessionId: string): AgentSessionBackgroundTaskStops | undefined =>
    this.sessions.has(sessionId) ? { supportsTaskStop: true, supportsStopAll: true } : undefined

  manageMcp: NonNullable<StructuredAgentSessionAdapter['manageMcp']> = async (
    record,
    operation
  ) => {
    const live = this.sessions.get(record.sessionId)
    if (live?.mspSessionId && !live.connection.closed) {
      return runMuseMspMcpOperation({
        connection: live.connection,
        sessionId: live.mspSessionId,
        operation
      })
    }
    if (operation.action !== 'status') {
      return { status: 'not-running' }
    }
    const accountDir =
      isAgentSessionAccountHome(record.accountHome) && 'path' in record.accountHome
        ? record.accountHome.path
        : resolveMuseAccountDir(await this.deps.resolveEnvironment())
    const connection = await this.openEphemeralConnection(accountDir, homedir(), true)
    try {
      const servers = await listMuseMspMcpServers(connection)
      return { status: 'not-running', servers }
    } finally {
      await connection.close(true).catch(() => undefined)
    }
  }

  copyConversation: NonNullable<StructuredAgentSessionAdapter['copyConversation']> = async (
    input
  ) => {
    input.signal?.throwIfAborted()
    const lastTurnId = input.checkpoint
      ? resolveMuseForkTurnId(input.providerSessionId, input.checkpoint.turnId)
      : undefined
    if (input.checkpoint && !lastTurnId) {
      const refusal = agentConversationCopyRefusal(
        'agent_session_operation_invalid',
        { reason: 'savedConversationMissing' },
        'Muse could not find the saved turn for this response. Open the chat again, then fork a response still in its history.'
      )
      refusal.refusal.createAttemptRefusedBeforeCommit = true
      throw refusal
    }
    const accountDir =
      isAgentSessionAccountHome(input.accountHome) && 'path' in input.accountHome
        ? input.accountHome.path
        : resolveMuseAccountDir(await this.deps.resolveEnvironment())
    const live = this.sessions.get(input.identity.sessionId)
    const connection =
      live && !live.connection.closed
        ? live.connection
        : await this.openEphemeralConnection(
            accountDir,
            homedir(),
            true,
            {},
            { persistSessionLog: true }
          )
    const ephemeral = !live || live.connection !== connection
    try {
      const { result } = await connection.command(
        'session/fork',
        {
          sessionId: input.providerSessionId,
          excludeItems: true,
          ...(lastTurnId ? { cutPoint: { lastTurnId } } : {})
        },
        { timeoutMs: FORK_TIMEOUT_MS, signal: input.signal }
      )
      const parsed = mspSessionResumeResultSchema.parse(result)
      await connection
        .command('session/leave', { sessionId: parsed.session.sessionId }, { timeoutMs: 2_000 })
        .catch(() => undefined)
      return {
        agent: 'muse',
        sessionId: parsed.session.sessionId,
        ...museResumeCursor(parsed.viewCursor)
      }
    } finally {
      if (ephemeral) {
        await connection.close(true).catch(() => undefined)
      }
    }
  }

  /** Sessionless `model/complete` over `muse serve --no-session-log` (creates zero sessions). */
  generateText: NonNullable<StructuredAgentSessionAdapter['generateText']> = async (input) => {
    if (input.shouldExecute && !input.shouldExecute()) {
      return null
    }
    const accountDir =
      isAgentSessionAccountHome(input.accountHome) && 'path' in input.accountHome
        ? input.accountHome.path
        : resolveMuseAccountDir(await this.deps.resolveEnvironment())
    let settleCompletion: ((text: string | null) => void) | undefined
    const targetCommandId = mintMspCommandId()
    const completion = new Promise<string | null>((resolve) => {
      settleCompletion = resolve
    })
    const onAbort = () => settleCompletion?.(null)
    input.signal?.addEventListener('abort', onAbort, { once: true })
    const connection = await this.openEphemeralConnection(accountDir, homedir(), true, {
      onNotification: (method, params) => {
        if (method !== 'model/completed' || !isMspRecord(params)) {
          return
        }
        if (params.commandId !== targetCommandId) {
          return
        }
        if (params.outcome === 'completed' && typeof params.text === 'string') {
          settleCompletion?.(params.text.trim() || null)
        } else {
          settleCompletion?.(null)
        }
      },
      onClose: () => settleCompletion?.(null)
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      // Asked again: the chat's account can change while the connection opens.
      if (input.shouldExecute?.() === false) {
        return null
      }
      await connection.request(
        'model/complete',
        {
          commandId: targetCommandId,
          maxTokens: 256,
          messages: [{ role: 'user', text: input.prompt }]
        },
        { timeoutMs: GENERATE_TEXT_TIMEOUT_MS, signal: input.signal }
      )
      return await Promise.race([
        completion,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), GENERATE_TEXT_TIMEOUT_MS)
          timer.unref()
        })
      ])
    } catch {
      return null
    } finally {
      if (timer) {
        clearTimeout(timer)
      }
      input.signal?.removeEventListener('abort', onAbort)
      await connection.close(true).catch(() => undefined)
    }
  }

  readCommands = (sessionId: string) => this.sessions.get(sessionId)?.commands

  refreshCommands = async (sessionId: string): Promise<void> => {
    await this.sessions.get(sessionId)?.refreshCommands()
  }

  renameProviderSession: NonNullable<StructuredAgentSessionAdapter['renameProviderSession']> =
    async ({ record, providerSessionId, name }) => {
      const session = this.sessions.get(record.sessionId)
      if (session?.mspSessionId === providerSessionId && !session.connection.closed) {
        await session.rename(name).catch(() => undefined)
      }
    }

  liveTurnId = (sessionId: string): string | null | undefined =>
    this.sessions.get(sessionId)?.liveTurnId

  holdsDispatch = (sessionId: string): boolean => this.sessions.get(sessionId)?.hasOpenWork ?? false

  heldSends = (sessionId: string): ReadonlySet<string> | undefined =>
    this.sessions.get(sessionId)?.heldSends

  holdsLiveProviderProcess = (sessionId: string, generation: string): boolean => {
    const session = this.sessions.get(sessionId)
    return session?.generation === generation && !session.connection.closed
  }

  closeSession: NonNullable<StructuredAgentSessionAdapter['closeSession']> = async (
    sessionId,
    observeClose,
    options
  ) => {
    const session = this.sessions.get(sessionId)
    if (!session) {
      return true
    }
    this.sessions.delete(sessionId)
    await session.close(true, options)
    observeClose?.({ root: 'exited', workload: 'exited' })
    return true
  }

  forceCloseSession: NonNullable<StructuredAgentSessionAdapter['forceCloseSession']> = async (
    sessionId,
    observeClose
  ) => {
    const session = this.sessions.get(sessionId)
    if (!session) {
      return true
    }
    this.sessions.delete(sessionId)
    await session.close(false)
    observeClose?.({ root: 'exited', workload: 'exited' })
    return true
  }

  disposeSession: NonNullable<StructuredAgentSessionAdapter['disposeSession']> = async (
    sessionId,
    observeClose,
    options
  ) => this.closeSession(sessionId, observeClose, options)

  acknowledgeSessionRelease = (sessionId: string): void => {
    const session = this.sessions.get(sessionId)
    if (session?.connection.closed) {
      this.sessions.delete(sessionId)
    }
  }

  async closeAll(): Promise<void> {
    const live = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.allSettled([
      ...live.map((session) => session.close(true)),
      ...(this.atRestCommands?.closeAll ? [this.atRestCommands.closeAll()] : [])
    ])
  }

  private requireSession(sessionId: string, fence: number): MuseMspSession {
    const session = this.sessions.get(sessionId)
    if (!session || session.input.fence !== fence) {
      throw new Error(`No active Muse MSP session for ${sessionId} at fence ${fence}`)
    }
    return session
  }

  private requirePromptSession(sessionId: string, fence: number, itemId: string): MuseMspSession {
    const session = this.sessions.get(sessionId)
    if (!session || session.input.fence !== fence || !session.mspSessionId) {
      throw new providerErrors.AgentSessionPromptUnavailableError(itemId)
    }
    return session
  }

  private async openEphemeralConnection(
    accountDir: string,
    cwd: string,
    experimentalApi: boolean,
    handlers: Partial<Parameters<NonNullable<MuseMspSessionDeps['openConnection']>>[1]> = {},
    options: { persistSessionLog?: boolean } = {}
  ): Promise<MspConnection> {
    const invocation = await resolveMuseMspInvocation({
      accountDir,
      resolveEnvironment: this.deps.resolveEnvironment,
      commandSettings: this.deps.resolveCommandSettings?.(),
      refreshEnvironmentAfterMiss: this.deps.refreshEnvironmentAfterMiss,
      resolveWorkingDirectory: () => cwd
    })
    const launch: ProviderProcessLaunch = {
      command: invocation.command,
      args: [
        ...invocation.prefixArgs,
        'serve',
        ...(options.persistSessionLog ? [] : ['--no-session-log'])
      ],
      cwd,
      env: invocation.env
    }
    const connection = this.deps.openConnection
      ? this.deps.openConnection(launch, handlers)
      : new StdioMspConnection(launch, handlers)
    try {
      await connection.initialize({
        experimentalApi,
        userInputDialogs: false,
        requestedCapabilities: []
      })
      return connection
    } catch (error) {
      await connection.close(true).catch(() => undefined)
      throw error
    }
  }
}
