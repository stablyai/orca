import type {
  AgentCliUpdate,
  AgentCliUpdateAgent,
  AgentCliUpdateCheckResult,
  AgentCliUpdateRunResult
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  createFakeRpcClient,
  rpcSuccess,
  type OpenStream,
  type SentRequest
} from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: Error) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export function cliOffer(
  agent: AgentCliUpdateAgent,
  installedVersion = '1.0.0',
  latestVersion = '2.0.0'
): AgentCliUpdate {
  return {
    agent,
    installedVersion,
    latestVersion,
    command: `npm i -g ${agent}`,
    runnable: true
  }
}

export type FakeAgentCliHost = {
  client: RpcClient
  getCheckCount: () => number
  getRunRequestCount: () => number
  resetCheckCount: () => void
  setCheckReply: (reply: AgentCliUpdateCheckResult) => void
  failNextCheck: (message?: string) => void
  holdNextCheck: () => {
    release: (reply?: AgentCliUpdateCheckResult) => void
    fail: (message?: string) => void
  }
  resolveRun: (agent: AgentCliUpdateAgent, result: AgentCliUpdateRunResult) => void
  rejectRun: (agent: AgentCliUpdateAgent, message?: string) => void
  emit: (event: unknown) => void
  disconnect: () => void
  reconnect: () => void
  wireSubscriberCount: () => number
}

export function createFakeAgentCliHost(): FakeAgentCliHost {
  let connState: ConnectionState = 'connected'
  let connectedAt = 1
  let checkCount = 0
  let runRequestCount = 0
  let checkReply: AgentCliUpdateCheckResult = { updates: [], current: [] }
  let nextCheckFailure: string | null = null
  const heldChecks: Deferred<AgentCliUpdateCheckResult>[] = []
  const pendingRuns = new Map<string, SentRequest[]>()

  const base = createFakeRpcClient({
    getState: () => connState,
    getLastConnectedAt: () => connectedAt,
    getGeneration: () => 1
  })

  const openStreams = (): OpenStream[] => base.streams.filter((stream) => stream.unsubscribes === 0)

  const emitReady = (stream: OpenStream) => {
    queueMicrotask(() => {
      if (connState === 'connected' && stream.unsubscribes === 0) {
        stream.emit({ type: 'ready' })
      }
    })
  }

  const client: RpcClient = {
    ...base,
    sendRequest: (method, params, options) => {
      if (method === 'agentCliUpdate.check') {
        checkCount += 1
        if (connState !== 'connected') {
          return Promise.reject(new Error('offline'))
        }
        const gate = heldChecks.shift()
        if (gate) {
          return gate.promise.then((reply) => rpcSuccess('check', reply))
        }
        if (nextCheckFailure !== null) {
          const message = nextCheckFailure
          nextCheckFailure = null
          return Promise.reject(new Error(message))
        }
        return Promise.resolve(rpcSuccess('check', checkReply))
      }
      if (method === 'agentCliUpdate.run') {
        runRequestCount += 1
        const rawAgent =
          typeof params === 'object' && params !== null && 'agent' in params ? params.agent : null
        if (typeof rawAgent !== 'string') {
          return Promise.reject(new Error('missing agent'))
        }
        const promise = base.sendRequest(method, params, options)
        const sent = base.requests.at(-1)
        if (sent) {
          const queue = pendingRuns.get(rawAgent) ?? []
          queue.push(sent)
          pendingRuns.set(rawAgent, queue)
        }
        return promise
      }
      return base.sendRequest(method, params, options)
    },
    subscribe: (method, params, onData, options) => {
      const stop = base.subscribe(method, params, onData, options)
      const opened = base.streams.at(-1)
      if (opened && method === 'runtime.clientEvents.subscribe' && connState === 'connected') {
        emitReady(opened)
      }
      return stop
    }
  }

  const takeRun = (agent: AgentCliUpdateAgent): SentRequest => {
    const sent = pendingRuns.get(agent)?.shift()
    if (!sent) {
      throw new Error(`no pending agentCliUpdate.run for ${agent}`)
    }
    return sent
  }

  const emit = (event: unknown) => {
    for (const stream of openStreams()) {
      stream.emit(event)
    }
  }

  return {
    client,
    getCheckCount: () => checkCount,
    getRunRequestCount: () => runRequestCount,
    resetCheckCount: () => {
      checkCount = 0
    },
    setCheckReply: (reply) => {
      checkReply = reply
    },
    failNextCheck: (message = 'check failed') => {
      nextCheckFailure = message
    },
    holdNextCheck: () => {
      const gate = deferred<AgentCliUpdateCheckResult>()
      heldChecks.push(gate)
      return {
        release: (reply) => gate.resolve(reply ?? checkReply),
        fail: (message = 'check failed') => gate.reject(new Error(message))
      }
    },
    resolveRun: (agent, result) => takeRun(agent).resolve(rpcSuccess(`run-${agent}`, result)),
    rejectRun: (agent, message = 'connection dropped') => takeRun(agent).reject(new Error(message)),
    emit,
    disconnect: () => {
      connState = 'disconnected'
      emit({ type: 'end' })
      base.pushState('disconnected')
    },
    reconnect: () => {
      if (connState === 'connected') {
        emit({ type: 'end' })
      }
      const pendingWhileOffline = openStreams()
      connState = 'connected'
      connectedAt += 1
      base.pushState('connected')
      for (const stream of pendingWhileOffline) {
        emitReady(stream)
      }
    },
    wireSubscriberCount: () => openStreams().length
  }
}

export async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 16; i += 1) {
    await Promise.resolve()
  }
}
