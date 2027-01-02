import { fork, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  PANEL_POST_WITH_RECEIPT,
  pluginWorkerPanelPostSchema,
  type PluginPanelPostReceipt
} from '#shared/plugins/workers/plugin-panel-bridge-protocol'
import {
  PLUGIN_CONNECTION_SHUTDOWN_GRACE_MS,
  PLUGIN_WORKER_INVOKE_TIMEOUT_MS,
  PLUGIN_WORKER_READY_TIMEOUT_MS,
  PLUGIN_WORKER_SHUTDOWN_GRACE_MS,
  readPluginWorkerEvent,
  type PluginWorkerReady,
  WORKER_EVENTS,
  WORKER_METHODS
} from '#shared/plugins/workers/plugin-host-protocol'
import {
  pluginEvent,
  pluginOutcomeResponse,
  pluginRequest,
  pluginResult,
  normalizePluginErrorCode,
  readPluginEnvelope,
  type PluginEnvelope
} from '#shared/plugins/frames/plugin-protocol'
import type { PluginWorkerHandle, StartPluginWorkerOptions } from './plugin-host-process-types'
import {
  requestError,
  sendPluginWorkerRequest,
  type PendingCall,
  type PluginWorkerRequestChannel
} from './plugin-worker-requests'
import { PluginWorkerRefusedError } from '../worker-supervision/plugin-worker-refused-error'
import * as workerEnv from './plugin-worker-env'
import { pipePluginWorkerOutput } from './plugin-worker-output-buffer'
import { PluginWorkerHostCalls } from './plugin-worker-host-calls'
import { createPluginWorkerEventWindow } from './plugin-worker-event-window'
import { createPluginWorkerChatConnections } from './plugin-worker-chat-connections'
import { createPluginWorkerChatSignIns } from './plugin-worker-chat-sign-ins'
import { createPluginWorkerCloseDeadline } from './plugin-worker-close-deadline'
import {
  createPluginWorkerJob,
  endPluginWorkerTree,
  reapPluginWorkerGroup
} from './plugin-worker-tree-end'

const PLUGIN_WORKER_EVENT_TIMEOUT_MS = 5 * 60_000

/** Fork the unpacked entry because Node cannot execute inside app.asar. */
export function resolvePluginHostEntryPath(appPath: string, isPackaged: boolean): string {
  const basePath = isPackaged ? appPath.replace('app.asar', 'app.asar.unpacked') : appPath
  const direct = join(basePath, 'plugin-host-entry.js')
  return existsSync(direct) ? direct : join(basePath, 'out', 'main', 'plugin-host-entry.js')
}

function launchPluginWorker(
  entryPath: string,
  holdsConnection: boolean
): { child: ChildProcess; useStructuredJson: boolean } {
  const aotLaunch = workerEnv.resolvePluginHostAotLaunch()
  const child: ChildProcess = aotLaunch
    ? spawn(aotLaunch.program, aotLaunch.args, {
        // Windows searches cwd before PATH: beside Orca.exe, a plugin's bare `orca` would open the desktop app.
        cwd: dirname(process.platform === 'win32' ? aotLaunch.program : process.execPath),
        ...workerEnv.pluginWorkerLaunchOptions(aotLaunch.env, {
          holdsConnection,
          electronFork: false
        }),
        serialization: aotLaunch.serialization,
        ...(process.platform === 'win32' ? { windowsHide: true } : {})
      })
    : fork(entryPath, [], {
        cwd: dirname(process.execPath),
        ...workerEnv.pluginWorkerLaunchOptions(workerEnv.pluginWorkerEnv(), { holdsConnection }),
        serialization: 'advanced',
        execArgv: ['--max-semi-space-size=4']
      })
  return { child, useStructuredJson: aotLaunch?.serialization === 'json' }
}

export async function startPluginWorker(
  options: StartPluginWorkerOptions
): Promise<PluginWorkerHandle> {
  const { pluginId, rootDir, mainEntry, entryPath, log } = options
  const readyTimeoutMs = options.readyTimeoutMs ?? PLUGIN_WORKER_READY_TIMEOUT_MS
  const invokeTimeoutMs = options.invokeTimeoutMs ?? PLUGIN_WORKER_INVOKE_TIMEOUT_MS
  const eventTimeoutMs = options.eventTimeoutMs ?? PLUGIN_WORKER_EVENT_TIMEOUT_MS
  const holdsConnection = options.holdsConnection === true
  const shutdownGraceMs = holdsConnection
    ? PLUGIN_CONNECTION_SHUTDOWN_GRACE_MS
    : PLUGIN_WORKER_SHUTDOWN_GRACE_MS
  const tag = `[plugin:${pluginId}]`

  const { child, useStructuredJson } = launchPluginWorker(entryPath, holdsConnection)
  // Before its first message, which is what loads the plugin.
  const job = holdsConnection ? createPluginWorkerJob(child) : null
  if (holdsConnection && process.platform === 'win32' && !job) {
    log('warn', `${tag} runs without a job, so what it starts can outlive it`)
  }
  pipePluginWorkerOutput(child.stdout, 'info', log)
  pipePluginWorkerOutput(child.stderr, 'error', log)
  workerEnv.attachPluginWorkerWatchdogPipe(child)

  const pendingCommands = new Map<number, PendingCall>()
  const exitCallbacks: ((code: number | null) => void)[] = []
  // One id space for host → worker requests: commands and event deliveries share `res`.
  let nextId = 0
  let exited = false
  let exitCode: number | null = null
  let disposed = false
  let lastActivityAt = Date.now()

  const sendToChild = (message: PluginEnvelope): void => {
    if (child.connected) {
      child.send(workerEnv.encodePluginIpcMessage(message, useStructuredJson))
    }
  }

  /** Settles when the process has exited and, where Orca ended it, its children too. */
  const gone = Promise.withResolvers<void>()
  let treeEnd: Promise<void> | null = null
  function killWorker(): void {
    if (holdsConnection) {
      treeEnd ??= endPluginWorkerTree(child, job)
      chat?.endAll('the plugin is being stopped')
    } else {
      child.kill('SIGKILL')
    }
  }

  const events = createPluginWorkerEventWindow({
    timeoutMs: eventTimeoutMs,
    nextId: () => nextId++,
    send: (id, event, payload) =>
      sendToChild(pluginRequest(id, WORKER_METHODS.deliverEvent, { event, payload })),
    kill: (reason) => {
      log('error', `${tag} ${reason}`)
      killWorker()
    }
  })

  const requests: PluginWorkerRequestChannel = {
    pending: pendingCommands,
    send: sendToChild,
    nextId: () => nextId++,
    // A connection holder that Orca ends takes nothing more, long before it has exited.
    isRunning: () => !exited && !disposed && !treeEnd,
    tag
  }
  const chat = holdsConnection
    ? createPluginWorkerChatConnections(requests, { kill: killWorker, gone: gone.promise }, log)
    : null
  const signIns = holdsConnection ? createPluginWorkerChatSignIns(requests) : null

  function postWithReceipt(params: unknown): PluginPanelPostReceipt {
    const post = pluginWorkerPanelPostSchema.safeParse(params)
    if (!post.success) {
      return { status: 'refused', reason: 'invalid_params' }
    }
    if (!requests.isRunning() || !options.onPanelPost) {
      return { status: 'unknown' }
    }
    try {
      return options.onPanelPost(post.data) ?? { status: 'unknown' }
    } catch {
      // A channel can fail after other channels have already been sent the post.
      return { status: 'unknown' }
    }
  }

  function rejectAllPending(reason: string): void {
    for (const [callId, entry] of pendingCommands) {
      clearTimeout(entry.timer)
      pendingCommands.delete(callId)
      entry.reject(requestError('unavailable', reason))
    }
    events.clear()
  }

  child.on('exit', (code) => {
    exited = true
    exitCode = code
    if (holdsConnection) {
      reapPluginWorkerGroup(child, job)
    }
    rejectAllPending(`${tag} worker exited before responding`)
    chat?.endAll('the plugin stopped')
    const reportExit = (): void => {
      exitCallbacks.forEach((callback) => callback(code))
      gone.resolve()
    }
    // Why: a crash report starts the next worker, which must not meet this one's children.
    if (treeEnd) {
      void treeEnd.then(reportExit)
    } else {
      reportExit()
    }
  })
  child.on('disconnect', () => {
    // IPC may close while the worker remains alive; kill it to enter normal supervision.
    rejectAllPending(`${tag} worker disconnected before responding`)
    if (!exited) {
      killWorker()
    }
  })

  const ready = await new Promise<PluginWorkerReady>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      fail(new Error(`${tag} worker did not become ready within ${readyTimeoutMs}ms`))
      killWorker()
    }, readyTimeoutMs)
    function fail(error: Error): void {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        reject(error)
      }
    }
    const onAbort = (): void => {
      fail(new Error(`${tag} worker startup was cancelled`))
      killWorker()
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', (error) => {
      const failure = new Error(`${tag} worker process error: ${error.message}`)
      fail(failure)
      killWorker()
      // fail() stops acting after readiness; reject post-ready in-flight calls here too.
      rejectAllPending(failure.message)
    })
    child.on('exit', (code) => fail(new Error(`${tag} worker exited before ready (code ${code})`)))
    const inFlightHostCalls = new PluginWorkerHostCalls()
    child.once('exit', () => inFlightHostCalls.cancelAll())
    child.on('message', (raw) => {
      const message = readPluginEnvelope(workerEnv.decodePluginIpcMessage(raw, useStructuredJson))
      if (!message) {
        log('warn', 'ignoring malformed worker message')
        return
      }
      switch (message.kind) {
        case 'res': {
          lastActivityAt = Date.now()
          const entry = pendingCommands.get(message.id)
          if (events.settle(message.id) || !entry) {
            return
          }
          clearTimeout(entry.timer)
          pendingCommands.delete(message.id)
          if (message.error) {
            const code = normalizePluginErrorCode(message.error.code)
            entry.reject(requestError(code, message.error.message || 'plugin command failed'))
          } else {
            entry.resolve(message.result)
          }
          return
        }
        case 'req': {
          lastActivityAt = Date.now()
          const { id } = message
          const signal = inFlightHostCalls.start(id)
          if (!signal) {
            log('warn', `ignoring a second call with the open id ${id}`)
            return
          }
          const { method, params } = message
          if (method === PANEL_POST_WITH_RECEIPT) {
            const receipt = postWithReceipt(params)
            if (inFlightHostCalls.finish(id)) {
              sendToChild(pluginResult(id, receipt))
            }
            return
          }
          void (
            chat?.handleCall(method, params) ??
            signIns?.handleCall(method, params) ??
            options.executeHostCall(method, params, signal)
          ).then((outcome) => {
            lastActivityAt = Date.now()
            if (inFlightHostCalls.finish(id)) {
              sendToChild(pluginOutcomeResponse(id, outcome))
            }
          })
          return
        }
        case 'cancel':
          inFlightHostCalls.cancel(message.id)
          return
        case 'evt':
          break
      }
      const event = readPluginWorkerEvent(message)
      if (event?.event === WORKER_EVENTS.ready && !settled) {
        settled = true
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        resolve(event.payload)
      } else if (event?.event === WORKER_EVENTS.panelPost) {
        lastActivityAt = Date.now()
        options.onPanelPost?.(event.payload)
      } else if (event?.event === WORKER_EVENTS.log) {
        log(event.payload.level, event.payload.message)
      } else if (event?.event === WORKER_EVENTS.fatal) {
        const reason = `${tag} worker crashed: ${event.payload.error}`
        // fail() only reaches a startup caller; after readiness the plugin log is the only record.
        if (settled) {
          log('error', reason)
        }
        fail(
          holdsConnection && event.payload.cannotLoad
            ? new PluginWorkerRefusedError(reason)
            : new Error(reason)
        )
        rejectAllPending(reason)
        killWorker()
      }
    })
    sendToChild(
      pluginEvent(WORKER_EVENTS.init, {
        pluginId,
        pluginRoot: rootDir,
        mainEntry,
        grantedCapabilities: [...options.grantedCapabilities],
        ...(options.allowProposed ? { allowProposed: true } : {}),
        ...(holdsConnection ? { holdsConnection, shutdownGraceMs } : {})
      })
    )
    if (options.signal?.aborted) {
      onAbort()
    }
  }).catch(async (error: unknown) => {
    // Why: the next worker of this plugin may start as soon as this rejects.
    if (holdsConnection && child.pid !== undefined) {
      await gone.promise
    }
    throw error
  })

  let closed: Promise<void> | null = null
  const closeDeadline = createPluginWorkerCloseDeadline((graceMs) => {
    log('warn', `${tag} did not exit within ${graceMs}ms of shutdown`)
    killWorker()
  })

  return {
    commands: ready.commands,
    ...(chat && signIns
      ? {
          chat: {
            apps: ready.chatApps ?? [],
            signIns: ready.chatSignIns ?? [],
            signIn: signIns.signIn,
            connect: chat.connect,
            holdPosts: chat.holdPosts
          }
        }
      : {}),
    invokeCommand(commandId, args) {
      return sendPluginWorkerRequest(
        requests,
        WORKER_METHODS.invokeCommand,
        { commandId, args },
        invokeTimeoutMs,
        commandId
      )
    },
    requestFromPanel({ name, input, panel, timeoutMs, signal }) {
      return sendPluginWorkerRequest(
        requests,
        WORKER_METHODS.panelRequest,
        { name, input, panel },
        timeoutMs,
        name,
        signal
      )
    },
    runHook(event, payload, timeoutMs) {
      return sendPluginWorkerRequest(
        requests,
        WORKER_METHODS.runHook,
        { event, payload },
        timeoutMs,
        `hook ${event}`
      )
    },
    notifyDataChanged(change) {
      if (!exited && !disposed) {
        sendToChild(pluginEvent(WORKER_EVENTS.dataChanged, change))
      }
    },
    deliverEvent(event, payload) {
      if (exited || disposed) {
        return
      }
      lastActivityAt = Date.now()
      events.deliver(event, payload)
    },
    lastActivityAt: () => lastActivityAt,
    inFlightCount: () => pendingCommands.size + events.inFlightCount(),
    dispose(closeWithinMs = shutdownGraceMs) {
      disposed = true
      events.clear()
      chat?.endAll('the plugin was stopped')
      if (exited) {
        return gone.promise
      }
      if (!closed) {
        closed = gone.promise.then(() => closeDeadline.clear())
        sendToChild(pluginEvent(WORKER_EVENTS.shutdown))
      }
      closeDeadline.arm(Math.min(closeWithinMs, shutdownGraceMs))
      return closed
    },
    kill() {
      killWorker()
    },
    onExit(callback) {
      if (exited) {
        callback(exitCode)
      } else {
        exitCallbacks.push(callback)
      }
    }
  }
}
