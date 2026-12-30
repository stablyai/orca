import {
  isAgentChatPermissionMode,
  type AgentChatPermissionChoice
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  isAbortSignalReason,
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { errorMessage } from '#shared/errors/error-message'
import { zcodeModeOfPermissionMode } from './zcode-collaboration-modes'

const PERMISSION_RANK: Partial<Record<AgentChatPermissionChoice, number>> = {
  ask: 0,
  'accept-edits': 1,
  'full-access': 2
}

function runningExceedsDesired(
  running: AgentChatPermissionChoice | undefined,
  desired: AgentChatPermissionChoice | null
): boolean {
  if (!desired || desired === 'own') {
    return false
  }
  const desiredRank = PERMISSION_RANK[desired]
  if (desiredRank === undefined) {
    return false
  }
  const runningRank = running !== undefined ? PERMISSION_RANK[running] : undefined
  return runningRank === undefined || runningRank > desiredRank
}

export function resolveZcodeStartupPermissionMode(
  launchPermission: AgentChatPermissionChoice | undefined,
  pickedPermission: AgentChatPermissionChoice | undefined,
  runningPermission: AgentChatPermissionChoice | undefined
): AgentChatPermissionChoice | 'unconfirmed' {
  const overridden =
    (launchPermission !== undefined && launchPermission !== 'own') ||
    (pickedPermission !== undefined && pickedPermission !== 'own')
  return !overridden && launchPermission === 'own' ? 'own' : (runningPermission ?? 'unconfirmed')
}

export type ZcodeModeWriteQueueDeps = {
  isOpen: () => boolean
  runningPermissionMode: () => AgentChatPermissionChoice | undefined
  writeOption: (
    key: string,
    value: string,
    timeoutMs: number | null,
    signal?: AbortSignal
  ) => Promise<Readonly<Record<string, string>>>
}

export class ZcodeModeWriteQueue {
  private chain: Promise<void> = Promise.resolve()
  private permissionSeq = 0
  private pendingModeOps = 0
  private desiredPermissionMode: AgentChatPermissionChoice | null = null
  private permissionApplyError: Error | null = null

  constructor(private readonly deps: ZcodeModeWriteQueueDeps) {}

  enqueue<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    throwIfSignalAborted(signal)
    this.pendingModeOps += 1
    const op = this.chain
      .then(() => {
        throwIfSignalAborted(signal)
        return run()
      })
      .finally(() => {
        this.pendingModeOps -= 1
      })
    this.chain = op.then(
      () => undefined,
      () => undefined
    )
    if (!signal) {
      return op
    }
    void op.catch(() => undefined)
    return waitForPromiseWithSignal(op, signal)
  }

  writeOption(
    key: string,
    value: string,
    defaultTimeoutMs: number,
    signal?: AbortSignal
  ): Promise<Readonly<Record<string, string>>> {
    if (key === 'permissionMode') {
      return this.writePermissionMode(value, defaultTimeoutMs, signal)
    }
    if (key === 'interactionMode') {
      return this.enqueue(() => this.deps.writeOption(key, value, defaultTimeoutMs, signal), signal)
    }
    return this.deps.writeOption(key, value, signal ? null : defaultTimeoutMs, signal)
  }

  async applyPermissionMode(mode: AgentChatPermissionChoice, timeoutMs: number): Promise<void> {
    if (mode === 'own') {
      this.permissionSeq += 1
      this.desiredPermissionMode = 'own'
      this.permissionApplyError = null
      return
    }
    await this.writePermissionMode(mode, timeoutMs)
  }

  writePermissionMode(
    value: string,
    timeoutMs: number | null,
    signal?: AbortSignal
  ): Promise<Readonly<Record<string, string>>> {
    if (!isAgentChatPermissionMode(value) || !zcodeModeOfPermissionMode(value)) {
      return Promise.reject(new Error(`ZCode has no collaboration mode for permission "${value}"`))
    }
    if (signal?.aborted) {
      try {
        throwIfSignalAborted(signal)
      } catch (error) {
        return Promise.reject(error)
      }
    }
    const seq = ++this.permissionSeq
    this.desiredPermissionMode = value
    const op = this.enqueue(async () => {
      try {
        if (seq !== this.permissionSeq) {
          return { permissionMode: value }
        }
        throwIfSignalAborted(signal)
        const updated = await this.deps.writeOption('permissionMode', value, timeoutMs, signal)
        if (seq === this.permissionSeq) {
          this.permissionApplyError = null
        }
        return updated
      } catch (error) {
        if (seq === this.permissionSeq) {
          this.permissionApplyError =
            error instanceof Error ? error : new Error(errorMessage(error))
        }
        throw error
      }
    })
    if (!signal) {
      return op
    }
    void op.catch(() => undefined)
    return waitForPromiseWithSignal(op, signal)
  }

  get pending(): boolean {
    return this.pendingModeOps > 0
  }

  canSend(mode: AgentChatPermissionChoice): boolean {
    const running = this.deps.runningPermissionMode()
    return (
      this.deps.isOpen() &&
      !runningExceedsDesired(running, mode) &&
      !(this.permissionApplyError && runningExceedsDesired(running, this.desiredPermissionMode))
    )
  }

  async waitForTurn(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    let retried = false
    let waitedForInFlight = this.pending
    for (;;) {
      while (this.pending) {
        waitedForInFlight = true
        await waitForPromiseWithSignal(this.chain, signal)
      }
      if (!this.deps.isOpen()) {
        throw new Error('ZCode session is not open')
      }
      if (
        !this.permissionApplyError ||
        !runningExceedsDesired(this.deps.runningPermissionMode(), this.desiredPermissionMode)
      ) {
        return
      }
      if (
        !waitedForInFlight &&
        !retried &&
        this.desiredPermissionMode &&
        this.desiredPermissionMode !== 'own'
      ) {
        throwIfSignalAborted(signal)
        retried = true
        const retry = this.writePermissionMode(this.desiredPermissionMode, timeoutMs)
        void retry.catch(() => undefined)
        try {
          await waitForPromiseWithSignal(retry, signal)
        } catch (error) {
          if (isAbortSignalReason(signal, error)) {
            throw error
          }
        }
        continue
      }
      throw this.permissionApplyError
    }
  }
}
