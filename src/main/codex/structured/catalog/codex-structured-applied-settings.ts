import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { StructuredAgentSessionModelEvidence } from '../../../native-chat/agent-session-wire/options/structured-agent-session-model-evidence'
import { AGENT_SESSION_GOAL_CONTROL_COPY } from '../../../../shared/agent-session/view/agent-session-goal-control-copy'
import { isCodexAppServerUnsupportedError } from '../../app-server/codex-app-server-session'
import { isAgentSessionInteractionMode } from '#shared/agent-session/options/permissions/agent-session-interaction-mode'
import { readRecord } from '../../app-server/codex-item-field-readers'
import {
  isCodexAppServerRequestError,
  isCodexMethodRefusal
} from '../../app-server/codex-app-server-request-error'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import {
  providerDiagnosticOf,
  type ProviderDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'

type Settings = { model?: string; effort?: string | null; interactionMode?: string }

const SETTING_KEYS = ['model', 'effort', 'interactionMode'] as const

/** Only explicit method declarations permit compatibility fallback. */
export function codexMethodUnavailable(error: unknown, method: string): boolean {
  if (isCodexAppServerUnsupportedError(error) && error instanceof Error) {
    return error.message.includes(method)
  }
  return (
    isCodexAppServerRequestError(error) &&
    error.method === method &&
    (error.code === -32601 ||
      // Codex < 0.133 refuses an unknown method as serde's unknown variant; other variants are bad params.
      (isCodexMethodRefusal(error) && error.message.includes(`\`${method}\``)) ||
      (error.message.includes(method) &&
        /(?:method|capability).*(?:unavailable|unsupported|not found)/i.test(error.message)))
  )
}

/** Receipt-level evidence must not wait behind the host mutation that needs it. */
export class CodexAppliedSettings {
  private snapshot: Settings = {}
  private readonly pending = new Set<Settings>()
  private readonly listeners = new Set<() => void>()
  private ended = false
  private unsupported = false

  readonly modelEvidence = new StructuredAgentSessionModelEvidence()

  /** Unknown until Codex names it: a resume before 0.156 doesn't, and only a change is echoed. */
  get interactionModeKnown(): boolean {
    return this.snapshot.interactionMode !== undefined
  }

  /** The mode Codex reports for the thread, unless a write it has not confirmed asks for another. */
  get confirmedInteractionMode(): string | undefined {
    const { interactionMode } = this.snapshot
    return this.equivalent({ interactionMode }) ? interactionMode : undefined
  }

  observe(value: unknown): void {
    const row = readRecord(value)
    const { mode } = readRecord(row.collaborationMode)
    const previous = this.snapshot
    this.snapshot = {
      ...(typeof row.model === 'string' ? { model: row.model } : {}),
      ...(typeof row.effort === 'string' || row.effort === null ? { effort: row.effort } : {}),
      ...(typeof row.model === 'string' && isAgentSessionInteractionMode(mode)
        ? { interactionMode: mode }
        : {})
    }
    this.modelEvidence.report(this.snapshot.model)
    const changed = new Set(SETTING_KEYS.filter((key) => previous[key] !== this.snapshot[key]))
    if (changed.size === 0) {
      return
    }
    let through: Settings | undefined
    // Each changed field proves its earliest possible source; combine their FIFO lower bounds.
    for (const write of this.pending) {
      for (const key of changed) {
        if (write[key] !== undefined && write[key] === this.snapshot[key]) {
          through = write
          changed.delete(key)
        }
      }
      if (changed.size === 0) {
        break
      }
    }
    if (through) {
      for (const write of this.pending) {
        this.pending.delete(write)
        if (write === through) {
          break
        }
      }
    }
    for (const listener of this.listeners) {
      listener()
    }
  }

  end(): void {
    this.ended = true
    this.snapshot = {}
    this.pending.clear()
    for (const listener of this.listeners) {
      listener()
    }
  }

  attempt(choices: Settings): () => void {
    if (this.equivalent(choices)) {
      return () => {}
    }
    const write = {
      model: choices.model,
      effort: choices.effort,
      interactionMode: choices.interactionMode
    }
    this.pending.add(write)
    return () => this.pending.delete(write)
  }

  private equivalent(choices: Settings): boolean {
    const keys = SETTING_KEYS.filter(
      (key) => key !== 'interactionMode' || this.interactionModeKnown
    )
    if (keys.some((key) => choices[key] !== undefined && choices[key] !== this.snapshot[key])) {
      return false
    }
    for (const write of this.pending) {
      if (
        keys.some(
          (key) =>
            choices[key] !== undefined && write[key] !== undefined && write[key] !== choices[key]
        )
      ) {
        return false
      }
    }
    return true
  }

  private updateParams({ interactionMode, ...choices }: Settings): Record<string, unknown> {
    if (this.equivalent({ interactionMode })) {
      return choices
    }
    return {
      ...choices,
      // Codex reads only these model and effort beside a mode.
      collaborationMode: {
        mode: interactionMode,
        settings: {
          model: choices.model ?? this.snapshot.model,
          // An undefined effort is a pick its model lacks; it must not bring back the earlier one.
          reasoning_effort: ('effort' in choices ? choices.effort : this.snapshot.effort) ?? null,
          developer_instructions: null
        }
      }
    }
  }

  async install(
    connection: CodexAppServerConnection,
    threadId: string,
    choices: Settings,
    timeoutMs = 30_000,
    signal?: AbortSignal,
    onApplied?: () => void,
    onRefused?: () => void,
    onWriting?: () => void,
    awaitEcho = true
  ): Promise<{ ok: true } | { ok: false; rejected: string; refusal?: ProviderDiagnostic }> {
    throwIfSignalAborted(signal)
    if (this.unsupported || this.equivalent(choices)) {
      return { ok: true }
    }
    const deadline = Date.now() + timeoutMs
    const changed = Promise.withResolvers<void>()
    let replied = false
    const check = () => {
      if (this.ended) {
        expired.reject(new Error('codex settings connection ended'))
      } else if (replied && this.equivalent(choices)) {
        changed.resolve()
      }
    }
    void changed.promise.catch(() => {})
    this.listeners.add(check)
    const earlier = [...this.pending]
    const discard = this.attempt(choices)
    const expired = Promise.withResolvers<never>()
    const timer = setTimeout(
      () => expired.reject(new Error('codex settings application timed out')),
      timeoutMs
    )
    let rejected = false
    let refusal: ProviderDiagnostic | undefined
    try {
      const work = (async () => {
        try {
          onWriting?.()
          await connection.request(
            'thread/settings/update',
            { threadId, ...this.updateParams(choices) },
            {
              timeoutMs: Math.max(1, deadline - Date.now())
            }
          )
        } catch (error) {
          if (
            isCodexAppServerRequestError(error) ||
            codexMethodUnavailable(error, 'thread/settings/update')
          ) {
            discard()
            onRefused?.()
            if (codexMethodUnavailable(error, 'thread/settings/update')) {
              this.unsupported = true
              return
            }
            rejected = true
            refusal = providerDiagnosticOf(error)
          }
          throw error
        }
        onApplied?.()
        // Codex takes a thread's requests in order and echoes only a change, so this reply settles
        // every earlier write of the same fields.
        for (const write of earlier) {
          for (const key of SETTING_KEYS) {
            if (choices[key] !== undefined) {
              delete write[key]
            }
          }
        }
        if (!awaitEcho) {
          return
        }
        replied = true
        check()
        await changed.promise
      })()
      await waitForPromiseWithSignal(Promise.race([work, expired.promise]), signal)
      return { ok: true }
    } catch {
      throwIfSignalAborted(signal)
      return {
        ok: false,
        rejected: rejected
          ? AGENT_SESSION_GOAL_CONTROL_COPY.settingsRejected
          : AGENT_SESSION_GOAL_CONTROL_COPY.settingsUnconfirmed,
        ...(refusal ? { refusal } : {})
      }
    } finally {
      clearTimeout(timer)
      this.listeners.delete(check)
      changed.reject(new Error('codex settings wait ended'))
    }
  }
}
