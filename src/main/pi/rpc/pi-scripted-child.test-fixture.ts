import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import {
  JsonlRpcAgentExitError,
  type JsonlRpcAgentConnectionOptions
} from '../../jsonl-rpc/agent-connection'
import { JsonlRpcResponseError } from '../../jsonl-rpc/peer-reply'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import type { ScriptedAgentChild } from '../../runtime/agent-session/installation/structured-agent-scripted-child.test-fixture'
import type { PiRpcConnection } from './rpc-session'

type PiScriptOptions = {
  sessionDirectory?: string
  spawned?: PiRpcConnection['spawned']
  signedOut?: boolean
  model?: {
    provider: string
    id: string
    reasoning: boolean
    contextWindow?: number
    thinkingLevelMap?: Record<string, string | null>
  }
  /** Recorded native responses for requested levels, rather than a second clamp implementation. */
  appliedEfforts?: Readonly<Record<string, string>>
}

class ScriptedPiConnection implements PiRpcConnection {
  get spawned(): PiRpcConnection['spawned'] {
    return this.options.spawned
  }

  closed = false
  rootVerdict: PiRpcConnection['rootVerdict'] = 'live'
  processless = false
  spawnAbsence: PiRpcConnection['spawnAbsence'] = null
  lastCloseResult: PiRpcConnection['lastCloseResult'] = null
  readonly pid: number
  readonly file: string
  private readonly handshake = Promise.withResolvers<unknown>()
  private readonly exitListeners = new Set<() => void>()
  private firstStateRead = true
  private streaming = false
  private model: NonNullable<PiScriptOptions['model']>
  private effort = 'medium'

  constructor(
    launch: ProviderProcessLaunch,
    private readonly handlers: JsonlRpcAgentConnectionOptions,
    private readonly script: ScriptedAgentChild,
    private readonly received: string[],
    private readonly wire: string[],
    private readonly onClosed: () => void,
    number: number,
    /** A Pi with no login runs the unknown provider and lists no model. */
    private readonly signedOut = false,
    private readonly options: PiScriptOptions = {},
    private readonly inputs: { command: string; params: Record<string, unknown> }[] = []
  ) {
    this.model = options.model ?? { provider: 'scripted', id: 'model-1', reasoning: true }
    this.pid = 42_000 + number
    const index = launch.args.indexOf('--session')
    const directory = options.sessionDirectory ?? join(tmpdir(), 'orca-scripted-pi')
    this.file = index === -1 ? join(directory, `session-${number}.jsonl`) : launch.args[index + 1]
    void this.handshake.promise.catch(() => undefined)
  }

  async request(command: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (this.closed) {
      throw new Error('Scripted Pi connection closed')
    }
    this.wire.push(command)
    this.inputs.push({ command, params: { ...params } })
    if (command === 'get_state') {
      if (this.firstStateRead) {
        this.firstStateRead = false
        if (!this.script.holdHandshakes) {
          this.releaseHandshake()
        }
        return this.handshake.promise
      }
      return this.state()
    }
    if (command === 'get_available_models') {
      return { models: this.signedOut ? [] : [this.model] }
    }
    if (command === 'get_commands') {
      return { commands: [] }
    }
    if (command === 'get_session_stats') {
      // The script counts no tokens, so it states no context usage.
      return { sessionFile: this.file }
    }
    if (
      command === 'set_model' &&
      typeof params.provider === 'string' &&
      typeof params.modelId === 'string'
    ) {
      this.model = { ...this.model, provider: params.provider, id: params.modelId }
      return this.model
    }
    if (command === 'set_thinking_level' && typeof params.level === 'string') {
      this.effort = this.options.appliedEfforts?.[params.level] ?? params.level
      return {}
    }
    if (command === 'abort') {
      this.endTurn('aborted')
      return {}
    }
    throw new Error(`Unscripted Pi request: ${command}`)
  }

  async send(frame: JsonlRpcRecord): Promise<void> {
    if (this.closed || frame.type !== 'prompt' || typeof frame.message !== 'string') {
      throw new Error('Scripted Pi requires a live prompt')
    }
    this.inputs.push({ command: 'prompt', params: { message: frame.message, effort: this.effort } })
    this.received.push(frame.message)
    this.wire.push(`prompt:${frame.message}`)
    if (this.signedOut) {
      this.emit({
        type: 'response',
        command: 'prompt',
        success: false,
        error: 'No API key found for scripted'
      })
      return
    }
    if (!this.streaming) {
      this.streaming = true
      this.emit({ type: 'agent_start' })
    }
    this.emit({ type: 'message_end', message: { role: 'user', content: frame.message } })
    this.emit({
      type: 'response',
      command: 'prompt',
      success: true,
      data: { disposition: 'started' }
    })
    if (this.script.completeTurns) {
      this.endTurn('stop')
    }
  }

  setNativeEffort(level: string): void {
    this.effort = level
  }

  releaseHandshake(): void {
    if (!this.closed) {
      this.handshake.resolve(this.state())
    }
  }

  failHandshake(message: string): void {
    const error = withProviderDiagnostic(
      new JsonlRpcResponseError('get_state', message),
      providerDiagnostic(message, 'person')
    )
    this.handshake.reject(error)
    this.exit(error)
  }

  exitHandshake(message: string): void {
    // As the real connection: an exit fails the pending calls with its own exit error.
    const error = withProviderDiagnostic(
      new JsonlRpcAgentExitError(message),
      providerDiagnostic(message, 'log')
    )
    this.handshake.reject(error)
    this.exit(error)
  }

  async close(): Promise<Awaited<ReturnType<PiRpcConnection['close']>>> {
    if (!this.closed) {
      this.onClosed()
      const error = new Error('Scripted Pi closed')
      this.handshake.reject(error)
      this.exit(error)
    }
    return { root: 'exited', tree: 'exited' }
  }

  onExit(listener: () => void): void {
    if (this.rootVerdict === 'exited') {
      listener()
    } else {
      this.exitListeners.add(listener)
    }
  }

  pauseReading(): void {}
  resumeReading(): void {}

  private exit(error: Error): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.rootVerdict = 'exited'
    this.lastCloseResult = { root: 'exited', tree: 'exited' }
    this.handlers.onExit?.(error, {
      expected: false,
      exit: { code: 0, signal: null, processless: false }
    })
    this.exitListeners.forEach((listener) => listener())
    this.exitListeners.clear()
  }

  private endTurn(stopReason: string): void {
    if (!this.streaming) {
      return
    }
    this.streaming = false
    this.emit({
      type: 'message_end',
      message: { role: 'assistant', content: 'Scripted Pi reply', stopReason }
    })
    this.emit({ type: 'agent_end' })
    this.emit({ type: 'agent_settled' })
  }

  private emit(frame: JsonlRpcRecord): void {
    this.handlers.onRecord?.(frame)
  }

  private state() {
    return {
      sessionFile: this.file,
      // As a signed-out Pi reports it (capture `signed-out.jsonl`).
      model: this.signedOut ? { provider: 'unknown', id: 'unknown', reasoning: false } : this.model,
      thinkingLevel: this.effort,
      isStreaming: this.streaming,
      isCompacting: false,
      pendingMessageCount: 0
    }
  }
}

export type ScriptedPiChild = ScriptedAgentChild & {
  /** Every request command and prompt any spawn received, in order. */
  wire(): readonly string[]
  inputs(): readonly { command: string; params: Record<string, unknown> }[]
  signIn(): void
  setNativeEffort(level: string): void
}

export const piScriptedChild = (options: PiScriptOptions = {}): ScriptedPiChild => {
  const children: ScriptedPiConnection[] = []
  const received: string[] = []
  const wire: string[] = []
  const inputs: { command: string; params: Record<string, unknown> }[] = []
  let resumed = 0
  let closed = 0
  let signedOut = options.signedOut ?? false
  const script: ScriptedPiChild = {
    holdHandshakes: true,
    completeTurns: true,
    deps: {
      resolvePiLaunch: async ({ identity }) => {
        const handle = identity.providerHandle
        if (handle && (handle.transport !== 'jsonl-rpc' || handle.agent !== 'pi')) {
          throw new Error('Scripted Pi received another provider handle')
        }
        return {
          command: join(tmpdir(), 'orca-scripted-pi', 'fake-pi'),
          cwd: tmpdir(),
          fullAccess: true,
          previous: handle
            ? {
                linkId: 'scripted-previous',
                handle,
                origin: 'created',
                mintedAtFence: 0,
                observedAt: Date.now()
              }
            : null,
          ...(handle ? { sessionFile: handle.nativeId } : {})
        }
      },
      openPiConnection: (launch, handlers) => {
        if (launch.args.includes('--session')) {
          resumed += 1
        }
        const child = new ScriptedPiConnection(
          launch,
          handlers,
          script,
          received,
          wire,
          () => {
            closed += 1
          },
          children.length + 1,
          signedOut,
          options,
          inputs
        )
        children.push(child)
        return child
      },
      readProcessStartTime: async () => 1_700_000_000_000
    },
    releaseHandshake: () => children.at(-1)?.releaseHandshake(),
    failHandshake: (message) => children.at(-1)?.failHandshake(message),
    exitHandshake: (message) => children.at(-1)?.exitHandshake(message),
    prompts: () => received,
    spawns: () => children.length,
    resumes: () => resumed,
    closes: () => closed,
    wire: () => wire,
    inputs: () => inputs,
    setNativeEffort: (level) => children.at(-1)?.setNativeEffort(level),
    signIn: () => {
      signedOut = false
    }
  }
  return script
}
