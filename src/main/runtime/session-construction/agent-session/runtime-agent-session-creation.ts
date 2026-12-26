import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { TerminalCreateOptions } from '../../terminal/launch/terminal-create-options'
import { executionOwnerSupportsAgentSessionOperation } from './agent-session-owner-support'
import {
  type RuntimeAgentSessionRpcCaller,
  type RuntimeCreateAgentSessionRequest,
  type RuntimeCreateAgentSessionResult,
  AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS,
  AGENT_SESSION_OPERATION_FUTURE_SKEW_MS,
  parseAgentSessionOperationTimestamp
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { createHash } from 'node:crypto'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type {
  AgentSessionCreateOperation,
  AgentSessionCreateReclaimIdentity
} from './agent-session-create-operation'
import {
  deterministicAgentSessionUuid,
  isAgentSessionOperationOutcomeUnknown
} from '../../terminal/launch/runtime-agent-launch-resolution'
import { AgentLaunchUnbuildableError } from '../../terminal/launch/runtime-agent-terminal-startup'

export type RuntimeAgentSessionCreationHost = {
  getStore(): RuntimeStore | null
  getRuntimeId(): string
  getLocalProvider(): IPtyProvider | null
  resolveLaunchScope(
    selector: string,
    options: { wslUserAct?: boolean }
  ): Promise<TerminalWorkspaceLaunchScope>
  resolveStartupCwd(
    workspace: Pick<TerminalWorkspaceLaunchScope, 'path'>,
    requestedCwd?: string | null
  ): string | undefined
  createTerminal(selector: string, options: TerminalCreateOptions): Promise<RuntimeTerminalCreate>
  /** The terminal a lost create left behind, if its host still lists it. */
  reconcileTerminalCreate(
    worktreeId: string,
    terminalHandle: string,
    connectionId?: string | null
  ): Promise<RuntimeTerminalCreate | null>
}

/** Starts agent sessions for RPC callers, answering a repeated operation id from the first start. */
export class RuntimeAgentSessionCreation {
  private readonly operations = new Map<string, AgentSessionCreateOperation>()

  constructor(private readonly host: RuntimeAgentSessionCreationHost) {}

  async create(
    request: RuntimeCreateAgentSessionRequest,
    caller: RuntimeAgentSessionRpcCaller = {}
  ): Promise<RuntimeCreateAgentSessionResult> {
    if (!this.host.getStore()) {
      throw new Error('runtime_unavailable')
    }
    const now = Date.now()
    const operationTimestamp = parseAgentSessionOperationTimestamp(request.clientOperationId)
    if (
      operationTimestamp === null ||
      operationTimestamp > now + AGENT_SESSION_OPERATION_FUTURE_SKEW_MS
    ) {
      throw new Error('agent_session_operation_invalid')
    }
    const callerKey = caller.clientId?.trim() || `trusted-local:${caller.clientKind ?? 'runtime'}`
    const operationKey = `${callerKey}\0${request.clientOperationId}`
    const requestFingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          request.worktree,
          request.agent,
          request.prompt ?? null,
          request.promptDelivery ?? null,
          request.agentArgs ?? null,
          request.agentArgs === undefined ? 'host-default' : 'client-override',
          request.launchPreferences?.model ?? null,
          request.launchPreferences?.effort ?? null,
          request.launchPreferences?.mode ?? null,
          request.sessionOptions === undefined
            ? null
            : Object.entries(request.sessionOptions).sort(),
          request.extraAgentArgs ?? null,
          request.startupCwd ?? null,
          ...(request.trustWorktreeId ? [request.trustWorktreeId] : []),
          request.presentation ?? null,
          request.placement?.tabId ?? null,
          request.placement?.leafId ?? null,
          request.viewMode ?? null,
          ...(request.terminalKittyKeyboardProtocol === true ? ['kitty-keyboard'] : []),
          ...(request.claudeAccountId ? ['claude-account', request.claudeAccountId] : [])
        ])
      )
      .digest('base64url')
    const existing = this.operations.get(operationKey)
    if (existing) {
      if (existing.fingerprint !== requestFingerprint) {
        throw new Error('agent_session_operation_conflict')
      }
      let replayed: RuntimeCreateAgentSessionResult
      try {
        replayed = await existing.promise
      } catch (error) {
        const reclaimed = await this.reclaimFencedSpawn(existing.reclaim.identity)
        if (!reclaimed) {
          throw error
        }
        return { terminal: reclaimed, disposition: 'replayed' }
      }
      return { ...replayed, disposition: 'replayed' }
    }
    if (now - operationTimestamp > AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS) {
      // Expired tombstones must never turn unseen retries into fresh-spawn permission.
      throw new Error('agent_session_operation_expired')
    }
    let retainReplayFence = false
    const reclaim: AgentSessionCreateOperation['reclaim'] = {}
    const operation = (async (): Promise<RuntimeCreateAgentSessionResult> => {
      // Reserve before async preflight so racing retries cannot independently dispatch.
      // Only the agent-session RPC reaches here: the caller's own act, as its spawn below.
      const workspace = await this.host.resolveLaunchScope(request.worktree, { wslUserAct: true })
      if (
        !(await executionOwnerSupportsAgentSessionOperation(
          workspace,
          'create',
          () => this.host.getLocalProvider(),
          caller.signal
        ))
      ) {
        // Legacy launch remains client-owned until this pre-spawn check passes.
        throw new Error('agent_session_legacy_required')
      }
      const startupCwd = this.host.resolveStartupCwd(workspace, request.startupCwd)
      // Fingerprint resolved authority in fixed order; aliases/property order are only client syntax.
      const resolvedFingerprint = createHash('sha256')
        .update(
          JSON.stringify([
            workspace.id,
            request.agent,
            request.prompt ?? null,
            request.promptDelivery ?? null,
            request.agentArgs ?? null,
            request.agentArgs === undefined ? 'host-default' : 'client-override',
            request.launchPreferences?.model ?? null,
            request.launchPreferences?.effort ?? null,
            request.launchPreferences?.mode ?? null,
            request.sessionOptions === undefined
              ? null
              : Object.entries(request.sessionOptions).sort(),
            request.extraAgentArgs ?? null,
            startupCwd ?? null,
            ...(request.trustWorktreeId ? [request.trustWorktreeId] : []),
            request.presentation ?? null,
            request.placement?.tabId ?? null,
            request.placement?.leafId ?? null,
            request.viewMode ?? null,
            ...(request.terminalKittyKeyboardProtocol === true ? ['kitty-keyboard'] : []),
            ...(request.claudeAccountId ? ['claude-account', request.claudeAccountId] : [])
          ])
        )
        .digest('base64url')
      const settings = this.host.getStore()!.getSettings()
      if (!isTuiAgentEnabled(request.agent, settings.disabledTuiAgents)) {
        throw new Error('Selected agent is disabled. Choose an enabled agent before creating.')
      }
      let terminal: RuntimeTerminalCreate
      const executionOperationId = createHash('sha256')
        .update(this.host.getRuntimeId())
        .update('\0')
        .update(operationKey)
        .update('\0')
        .update(resolvedFingerprint)
        .digest('base64url')
      const operationTabId =
        request.placement?.tabId ?? deterministicAgentSessionUuid(`${executionOperationId}:tab`)
      const operationLeafId =
        request.placement?.leafId ?? deterministicAgentSessionUuid(`${executionOperationId}:leaf`)
      const operationHandle = `term_${deterministicAgentSessionUuid(`${executionOperationId}:handle`)}`
      // Record before dispatch: ORCA_TERMINAL_HANDLE is the only identity recoverable after a lost spawn.
      reclaim.identity = {
        worktreeId: workspace.id,
        connectionId: workspace.connectionId ?? null,
        terminalHandle: operationHandle
      }
      try {
        terminal = await this.host.createTerminal(`id:${workspace.id}`, {
          ...(caller.holder ? { holder: caller.holder } : {}),
          // Only the agent-session RPC reaches here: the caller's own act.
          wslUserAct: true,
          // No requested surface: the host-planned launch uses unknown.
          startupAgent: request.agent,
          ...(request.prompt ? { startupPrompt: request.prompt } : {}),
          startupPromptDelivery: request.promptDelivery,
          suppressStartupUpdatePrompt: request.promptDelivery === 'auto-submit',
          // TEMPORARY: see `startupPromptCarry`.
          startupPromptCarry: 'force-line',
          ...(request.agentArgs !== undefined ? { agentArgs: request.agentArgs } : {}),
          ...(request.sessionOptions !== undefined
            ? { sessionOptions: request.sessionOptions }
            : {}),
          ...(request.extraAgentArgs !== undefined
            ? { extraAgentArgs: request.extraAgentArgs }
            : {}),
          launchPreferences: request.launchPreferences,
          // Account env is re-prepared per attempt; exclude from fingerprints and let first spawn win.
          accountEnv: request.accountEnv,
          terminalImageViewerSupported: caller.terminalImageViewerSupported,
          ...(request.claudeAccountId && request.agent === 'claude'
            ? { launchClaudeAccountId: request.claudeAccountId }
            : {}),
          terminalKittyKeyboardProtocol: request.terminalKittyKeyboardProtocol,
          terminalColorQueryReplies: request.terminalColorQueryReplies,
          terminalViewAttributes: request.terminalViewAttributes,
          colorDevice: caller.colorDevice,
          cwd: startupCwd,
          ...(request.trustWorktreeId ? { trustWorktreeId: request.trustWorktreeId } : {}),
          presentation: request.presentation ?? 'background',
          tabId: operationTabId,
          leafId: operationLeafId,
          preAllocatedHandle: operationHandle,
          viewMode: request.viewMode,
          agentSessionCreateOperationId: executionOperationId,
          signal: caller.signal,
          onPtySpawnCommitted: () => {
            retainReplayFence = true
          }
        })
      } catch (error) {
        if (error instanceof AgentLaunchUnbuildableError) {
          throw new Error('agent_session_identity_required')
        }
        if (isAgentSessionOperationOutcomeUnknown(error)) {
          retainReplayFence = true
        }
        throw error
      }
      return { terminal, disposition: 'created' }
    })()
    this.operations.set(operationKey, {
      fingerprint: requestFingerprint,
      promise: operation,
      reclaim
    })
    const expireOperation = (): void => {
      const expiresAt = Math.max(now, operationTimestamp) + AGENT_SESSION_MAX_NEW_OPERATION_AGE_MS
      const timer = setTimeout(
        () => {
          if (this.operations.get(operationKey)?.promise === operation) {
            this.operations.delete(operationKey)
          }
        },
        Math.max(1, expiresAt - Date.now())
      )
      timer.unref?.()
    }
    try {
      const result = await operation
      expireOperation()
      return result
    } catch (error) {
      if (retainReplayFence) {
        // Unknown outcome may hide a live PTY; replay failure until expiry, never grant another spawn.
        expireOperation()
      } else if (this.operations.get(operationKey)?.promise === operation) {
        this.operations.delete(operationKey)
      }
      throw error
    }
  }

  // Adoption only: never spawn/kill during recovery; unreachable or ambiguous hosts replay the original failure.
  private async reclaimFencedSpawn(
    identity: AgentSessionCreateReclaimIdentity | undefined
  ): Promise<RuntimeTerminalCreate | null> {
    if (!identity) {
      return null
    }
    try {
      return await this.host.reconcileTerminalCreate(
        identity.worktreeId,
        identity.terminalHandle,
        identity.connectionId
      )
    } catch {
      // Unverifiable or ambiguous inventory is never evidence the PTY exited.
      return null
    }
  }
}
