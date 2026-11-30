import { parentPort } from 'node:worker_threads'
import { installFatalSignalListenerGuard } from '../../crash-reporting/fatal-signal-listener-guard'
import { setPluginHookRunner } from '../../plugins/hooks/plugin-hook-dispatch'
import type { PluginHookChainOutcome } from '../../../shared/plugins/workers/plugin-hook-chain'
import { AgentHookServer } from '../server/agent-hook-server'
import type { EnrichedAgentHookEventPayload } from '../server/server-types'
import { buildRendererAgentStatusEvent, type PaneRendererMeta } from './agent-hook-renderer-event'
import { AgentHookStatusBatcher } from './agent-hook-status-batcher'
import type {
  AgentHookHostCommandMethod,
  AgentHookHostRpcMethod,
  AgentHookHostToMainMessage,
  AgentHookMainCallbackRequest,
  AgentHookMainToHostMessage,
  AgentStatusDirectPortMessage
} from './agent-hook-host-protocol'

installFatalSignalListenerGuard()

const rawPort = parentPort
if (!rawPort) {
  throw new Error('agent-hook-host-worker-entry must run in a worker thread')
}
const port = rawPort

type DirectPostFn = (message: AgentStatusDirectPortMessage, portId?: number) => void
declare const __orcaPostDirect: DirectPostFn | undefined
const postDirect = (): DirectPostFn | undefined =>
  typeof __orcaPostDirect === 'function' ? __orcaPostDirect : undefined

const MAIN_RPC_TIMEOUT_MS = 10_000

const server = new AgentHookServer()
const paneMetaByKey = new Map<string, PaneRendererMeta>()
const pluginToolHooksWanted = { before: false, after: false }

let nextMainRpcId = 0
const pendingMainRpcs = new Map<
  number,
  {
    resolve: (value: unknown) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  }
>()

function postToMain(message: AgentHookHostToMainMessage): void {
  port.postMessage(message)
}

function callMain(request: AgentHookMainCallbackRequest): Promise<unknown> {
  const reqId = ++nextMainRpcId
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingMainRpcs.delete(reqId)
      reject(new Error(`mainRpc ${request.method} timed out`))
    }, MAIN_RPC_TIMEOUT_MS)
    timer.unref?.()
    pendingMainRpcs.set(reqId, { resolve, reject, timer })
    postToMain({ type: 'mainRpc', reqId, request })
  })
}

function isPluginHookChainOutcome(value: unknown): value is PluginHookChainOutcome {
  if (!value || typeof value !== 'object' || !('kind' in value)) {
    return false
  }
  return value.kind === 'continue' || value.kind === 'deny'
}

setPluginHookRunner({
  wants: (event) =>
    (event === 'agent.tool.before' && pluginToolHooksWanted.before) ||
    (event === 'agent.tool.after' && pluginToolHooksWanted.after),
  run: async (event, payload): Promise<PluginHookChainOutcome> => {
    if (event !== 'agent.tool.before' && event !== 'agent.tool.after') {
      return { kind: 'continue', payload }
    }
    try {
      const result = await callMain({ method: 'toolPluginHook', event, payload })
      return isPluginHookChainOutcome(result) ? result : { kind: 'continue', payload }
    } catch {
      return { kind: 'continue', payload }
    }
  }
})

const batcher = new AgentHookStatusBatcher((batch) => {
  postToMain({ type: 'statusBatch', batch })
})

function broadcastStatusRow(row: EnrichedAgentHookEventPayload, portId?: number): void {
  const direct = postDirect()
  if (!direct) {
    return
  }
  const payload = buildRendererAgentStatusEvent(row, paneMetaByKey.get(row.paneKey))
  if (payload) {
    direct({ type: 'set', payload }, portId)
  }
}

function replayToDirectPort(portId: number): void {
  if (!postDirect()) {
    return
  }
  for (const row of server.getEnrichedStatusSnapshot()) {
    broadcastStatusRow({ ...row, isReplay: true }, portId)
  }
}

server.setListener((row) => {
  broadcastStatusRow(row)
  batcher.enqueueUpdate(row)
})

server.setPaneStatusClearListener((clear) => {
  postDirect()?.({ type: 'clear', payload: clear })
  batcher.enqueueClear(clear)
})

server.subscribeStatusDrop((paneKey) => {
  batcher.enqueueDrop(paneKey)
})

server.setClaudeStatusLineListener((event) => {
  postToMain({ type: 'claudeStatusLine', event })
})

server.setTransportInterferenceListener((report) => {
  postToMain({ type: 'transportInterference', report })
})

server.setPaneKeyAliasPersistenceListener((entries) => {
  postToMain({ type: 'paneKeyAliasPersist', entries })
})

server.setStartupPromptClaimListener(
  (body) =>
    callMain({ method: 'startupPromptClaim', body }).then(
      (value) => (value === true || value === 'pending' ? value : false),
      () => false
    ),
  () => undefined
)

server.setTerminalPaneLifecycle({
  retireSavedRecord: (paneKey, exitedAt) => {
    void callMain({ method: 'terminalLifecycle.retireSavedRecord', paneKey, exitedAt }).catch(
      () => undefined
    )
    return undefined
  },
  agentExited: (paneKey) => {
    void callMain({ method: 'terminalLifecycle.agentExited', paneKey }).catch(() => undefined)
  },
  modelWaitElapsed: async (paneKey, wait) =>
    callMain({ method: 'terminalLifecycle.modelWaitElapsed', paneKey, wait }).then(
      (v) => v === true,
      () => false
    ),
  confirmProcessExit: async (paneKey, agent) =>
    callMain({ method: 'terminalLifecycle.confirmProcessExit', paneKey, agent }).then(
      (v) => (typeof v === 'boolean' ? v : null),
      () => null
    ),
  confirmShellAlone: async (paneKey, agent) =>
    callMain({ method: 'terminalLifecycle.confirmShellAlone', paneKey, agent }).then(
      (v) => (typeof v === 'boolean' ? v : null),
      () => null
    ),
  ownsProcess: () => true,
  isStopping: () => false,
  isReversibleStop: () => false,
  isPlaced: () => true
})

function invokeServerMethod(
  method: AgentHookHostCommandMethod | AgentHookHostRpcMethod,
  args: unknown[]
): unknown {
  const fn: unknown = Reflect.get(server, method)
  if (typeof fn !== 'function') {
    throw new Error(`Unknown host method: ${method}`)
  }
  return Reflect.apply(fn, server, args)
}

port.on(
  'message',
  (message: AgentHookMainToHostMessage | { __orcaDirectPortConnected: number }) => {
    if (message && typeof message === 'object' && '__orcaDirectPortConnected' in message) {
      replayToDirectPort(message.__orcaDirectPortConnected)
      return
    }
    switch (message.type) {
      case 'start':
        void server
          .start(message.options)
          .then(() => {
            postToMain({
              type: 'started',
              reqId: message.reqId,
              port: server.getPort(),
              token: server.getToken(),
              env: server.getEnv(),
              endpointFilePath: server.endpointFilePath,
              rows: server.getEnrichedStatusSnapshot()
            })
          })
          .catch((error: unknown) => {
            postToMain({
              type: 'startError',
              reqId: message.reqId,
              message: error instanceof Error ? error.message : String(error)
            })
          })
        break
      case 'stop':
        batcher.flush()
        server.stop(message.options)
        postToMain({
          type: 'stopped',
          ...(message.reqId !== undefined ? { reqId: message.reqId } : {})
        })
        break
      case 'command':
        try {
          invokeServerMethod(message.method, message.args)
        } catch (error) {
          console.error(`[agent-hook-host] command ${message.method} failed:`, error)
        }
        break
      case 'rpc':
        void Promise.resolve()
          .then(() => invokeServerMethod(message.method, message.args))
          .then((result) => postToMain({ type: 'rpcReply', reqId: message.reqId, result }))
          .catch((error: unknown) =>
            postToMain({
              type: 'rpcReply',
              reqId: message.reqId,
              error: error instanceof Error ? error.message : String(error)
            })
          )
        break
      case 'paneMeta':
        if (message.meta === null) {
          paneMetaByKey.delete(message.paneKey)
        } else {
          paneMetaByKey.set(message.paneKey, message.meta)
        }
        break
      case 'pluginToolHooksWanted':
        pluginToolHooksWanted.before = message.before
        pluginToolHooksWanted.after = message.after
        break
      case 'mainRpcReply': {
        const pending = pendingMainRpcs.get(message.reqId)
        if (!pending) {
          break
        }
        pendingMainRpcs.delete(message.reqId)
        clearTimeout(pending.timer)
        if (message.error !== undefined) {
          pending.reject(new Error(message.error))
        } else {
          pending.resolve(message.result)
        }
        break
      }
    }
  }
)
