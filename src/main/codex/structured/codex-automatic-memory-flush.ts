import { isPlainObject } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { PrepareAutomaticMemoryFlush } from '../../native-chat/agent-session-wire/structured-agent-session-memory-flush'
import type { CodexAppServerConnection } from '../app-server/codex-app-server-connection-types'
import type {
  CodexSession,
  CodexStructuredLaunch
} from './session-lifecycle/codex-structured-session-state'
import { codexMemoryFlushHookConfig } from './launch/codex-memory-flush-hooks'
import { runCodexMemoryFlushFork } from './codex-memory-flush-fork'

type Source = {
  sessionId: string
  fence: number
  launch: CodexStructuredLaunch
  current: () => boolean
  session: () => CodexSession | undefined
}
type Slot = Source & {
  abort: AbortController
  running?: Promise<void>
}

export class CodexAutomaticMemoryFlushes {
  private readonly slots = new Map<string, Slot>()
  private readonly helpers = new Map<CodexAppServerConnection, string>()

  constructor(
    private readonly prepare: () => PrepareAutomaticMemoryFlush | undefined,
    private readonly enabled: (sessionId: string) => boolean
  ) {}

  launch(source: Source): CodexStructuredLaunch {
    if (!this.prepare() || source.launch.readOnly || !this.enabled(source.sessionId)) {
      return source.launch
    }
    this.slots.get(source.sessionId)?.abort.abort()
    const slot = { ...source, abort: new AbortController() }
    this.slots.set(source.sessionId, slot)
    return {
      ...source.launch,
      appBoundGrants: true,
      threadConfig: {
        ...source.launch.threadConfig,
        ...codexMemoryFlushHookConfig(
          source.launch.env?.ORCA_CLI_COMMAND ?? source.launch.commandEnv?.ORCA_CLI_COMMAND
        )
      }
    }
  }

  async request(sessionId: string, fence: number, requestSignal?: AbortSignal): Promise<void> {
    const slot = this.slots.get(sessionId)
    if (!slot || slot.fence !== fence || !slot.current() || slot.abort.signal.aborted) {
      throw new Error('Memory preservation source changed')
    }
    if (slot.running) {
      throw new Error('Memory preservation is already running')
    }
    const signal = AbortSignal.any([
      slot.abort.signal,
      ...(requestSignal ? [requestSignal] : []),
      AbortSignal.timeout(120_000)
    ])
    const operation = this.run(slot, signal)
    slot.running = operation
    try {
      await operation
    } finally {
      if (slot.running === operation) {
        slot.running = undefined
      }
    }
  }

  async threadLaunch(
    sessionId: string,
    connection: CodexAppServerConnection,
    launch: CodexStructuredLaunch
  ): Promise<CodexStructuredLaunch> {
    if (!this.slots.has(sessionId)) {
      return launch
    }
    const response = await connection.request('config/read', { cwd: launch.cwd })
    const config = isPlainObject(response) ? response.config : undefined
    if (!isPlainObject(config)) {
      throw new Error('Memory preservation cannot retain the provider hook policy')
    }
    const hooks = config.hooks
    const states = isPlainObject(hooks) ? hooks.state : undefined
    if (states !== undefined && !isPlainObject(states)) {
      throw new Error('Memory preservation hook policy is invalid')
    }
    return {
      ...launch,
      threadConfig: {
        ...launch.threadConfig,
        'hooks.state': {
          ...(isPlainObject(states) ? states : {}),
          ...(isPlainObject(launch.threadConfig?.['hooks.state'])
            ? launch.threadConfig['hooks.state']
            : {})
        }
      }
    }
  }

  async cancel<T>(sessionId: string, then: () => Promise<T>): Promise<T> {
    const slot = this.slots.get(sessionId)
    slot?.abort.abort()
    await slot?.running?.catch(() => {})
    const cleanup = await Promise.allSettled(
      [...this.helpers].filter(([, id]) => id === sessionId).map(([helper]) => this.retire(helper))
    )
    const result = await then()
    const failed = cleanup.find((outcome) => outcome.status === 'rejected')
    if (failed?.status === 'rejected') {
      throw failed.reason
    }
    if (this.slots.get(sessionId) === slot) {
      if (slot?.current()) {
        slot.abort = new AbortController()
      } else {
        this.slots.delete(sessionId)
      }
    }
    return result
  }

  end(sessionId: string): void {
    const slot = this.slots.get(sessionId)
    slot?.abort.abort()
    this.slots.delete(sessionId)
  }

  async closeAll(then: () => Promise<void>): Promise<void> {
    const cleanup = await Promise.allSettled(
      [...this.slots.keys()].map((id) => this.cancel(id, async () => {}))
    )
    await then()
    const failed = cleanup.find((outcome) => outcome.status === 'rejected')
    if (failed?.status === 'rejected') {
      throw failed.reason
    }
  }

  private async run(slot: Slot, signal: AbortSignal): Promise<void> {
    const current = () => {
      signal.throwIfAborted()
      if (this.slots.get(slot.sessionId) !== slot || !slot.current()) {
        throw new Error('Memory preservation source changed')
      }
    }
    current()
    const source = slot.session()
    const prepare = this.prepare()
    if (!source || !prepare || source.ended) {
      throw new Error('Memory preservation source is not live')
    }
    const plan = await waitForPromiseWithSignal(
      prepare({ sessionId: slot.sessionId, fence: slot.fence, signal }),
      signal
    )
    if (!plan) {
      return
    }
    const verify = async () => {
      current()
      await plan.revalidate()
      current()
    }
    await verify()
    await runCodexMemoryFlushFork({
      launch: slot.launch,
      threadId: source.threadId,
      signal,
      plan: { ...plan, revalidate: verify },
      own: (helper) => this.helpers.set(helper, slot.sessionId),
      retire: (helper) => this.retire(helper)
    })
    await verify()
  }

  private async retire(helper: CodexAppServerConnection): Promise<void> {
    if (!(await helper.close()) || helper.processTreeUnproven) {
      throw new Error('Memory preservation helper exit is unconfirmed')
    }
    this.helpers.delete(helper)
  }
}
