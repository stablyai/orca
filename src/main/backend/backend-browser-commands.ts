import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import { hostedAutomationId } from '../runtime/browser/client-pages/hosted-automation-id'
import {
  checkedBrowserCommandSignal,
  remoteCliBrowserCommandId
} from '../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import type { BrowserClientHostViewer } from '#shared/browser/client-hosting/browser-client-host-placement'
import { sharedHostKey } from '#shared/remote-runtime/pairing/shared-host-keys'
import { BrowserClientHostLeaseAuthority } from '#shared/browser/client-hosting/browser-client-host-protocol'
import { pairedTeammateViewHost } from '#shared/remote-runtime/pairing/paired-teammate-views'
import type { PlacementHost } from '../runtime/environments/browser-hosting/prepare-browser-placement'
import { randomUUID } from 'node:crypto'
import { backendBrowserGrab } from './backend-browser-grab'
import { guestDocumentViewers, startBackendBrowserScreencast } from './backend-browser-screencast'
import type { ManagedBrowserProfileOwner } from '#shared/browser/profiles/browser-profile-scope'
import {
  BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY
} from '#shared/browser/runtime/browser-runtime-capabilities'
import type {
  RuntimeBrowserCommandsFactoryOptions,
  RuntimeBrowserIdentity
} from '../runtime/browser/installation/runtime-browser-commands-factory'
import { setManagedBrowserProfileDeleter } from '../runtime/browser-host/profiles/managed-browser-profile-removal'
import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import type { BackendPortRpc, BackendPortRpcCallOptions } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_BROWSER_ANSWER,
  BACKEND_BROWSER_COMMAND,
  BACKEND_BROWSER_GRAB
} from '#shared/backend/backend-runtime-contract'
import { BrowserError } from '../browser/browser-error'
import {
  browserCommandArguments,
  isBrowserCommandName,
  type BrowserCommandName
} from '../runtime/browser/commands/browser-command-arguments'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import { currentRpcCallRecord, type RpcCallRecord } from '../runtime/rpc/callers/active-call'

import type { RuntimeBrowserCommandHost } from '../runtime/browser/commands/browser-command-contracts'
import { readBrowserHostSnapshot, type BrowserHostSnapshot } from './backend-browser-host'

export type HostedAutomation = {
  op: 'automation'
  id: string
  method: string
  args: unknown
  caller: RpcCallerIdentity
}

export type BrowserCommandRequest = {
  bridgeCommandId?: string
  automationId?: string
  viewer?: { id: string; pairedDeviceId?: string; isBotShare?: boolean }
  snapshot?: BrowserHostSnapshot
  command: BrowserCommandName
  args: unknown[]
  caller: RpcCallRecord | undefined
}

type Extensions = NonNullable<RuntimeBrowserCommandsFactoryOptions['extensions']>
type BrowserServices = {
  startHost: (
    input: Parameters<PlacementHost['startHost']>[0],
    viewHost: string | undefined,
    viewer: BrowserClientHostViewer
  ) => ReturnType<PlacementHost['startHost']>
  closeHost: (id: string, message?: string) => Promise<boolean>
  retireHost: (id: string) => Promise<void>
  'browser.pagePromptAnswer': NonNullable<RuntimeBrowserCommandsFactoryOptions['answerPagePrompt']>
  'browser.screencast.ack': (
    subscriptionId: string,
    deviceId: string | undefined,
    seq: number
  ) => boolean
  'browser.identity.get': RuntimeBrowserIdentity['get']
  'browser.identity.set': RuntimeBrowserIdentity['set']
  'browser.extensionList': Extensions['list']
  'browser.extensionReload': Extensions['reload']
  deleteManagedProfile: (owner: ManagedBrowserProfileOwner) => Promise<boolean>
}

export type BrowserServiceRequest = {
  [K in keyof BrowserServices]: {
    service: K
    args: Parameters<BrowserServices[K]>
    caller?: RpcCallRecord
  }
}[keyof BrowserServices]

export type BrowserCommandReply =
  | { ok: true; value: unknown }
  | { ok: false; code: string; message: string; data?: unknown }

export function browserHostUnavailable(): never {
  throw new BrowserError(
    'browser_unavailable',
    'This browser command needs desktop workspace or window support that is unavailable in backend mode.'
  )
}

async function sendBrowserCommand(
  control: Pick<BackendPortRpc, 'call'>,
  method: string,
  request: BrowserCommandRequest | BrowserServiceRequest,
  signal: AbortSignal,
  options?: BackendPortRpcCallOptions
): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only main's private control handler answers this method.
  const reply = (await control.call(method, request, signal, options)) as BrowserCommandReply
  if (!reply.ok) {
    throw new BrowserError(reply.code, reply.message, reply.data)
  }
  return reply.value
}

export function backendPlacementHost(control: BackendPortRpc, shutdown: AbortSignal) {
  const call = (request: BrowserServiceRequest) =>
    sendBrowserCommand(control, BACKEND_BROWSER_COMMAND, request, shutdown)
  return {
    startHost: async (input) =>
      BrowserClientHostLeaseAuthority.parse(
        await call({
          service: 'startHost',
          args: [
            input,
            pairedTeammateViewHost(input.environment.id) ?? undefined,
            sharedHostKey(input.environment.id) ? 'teammate' : 'own-computer'
          ]
        })
      ),
    closeHost: async (id, error) =>
      (await call({ service: 'closeHost', args: [id, error?.message] })) === true,
    retireBrowserClientHost: async (id) => {
      await call({ service: 'retireHost', args: [id] }).catch((error) => {
        console.warn('[runtime-environments] browser client host retirement failed:', error)
      })
    }
  } satisfies PlacementHost & { retireBrowserClientHost(id: string): Promise<void> }
}

export function backendBrowserServices(
  control: Pick<BackendPortRpc, 'call'>,
  shutdown: AbortSignal
): RuntimeBrowserCommandsFactoryOptions {
  function call<K extends keyof BrowserServices>(
    request: BrowserServiceRequest & { service: K }
  ): ReturnType<BrowserServices[K]> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main dispatches each service to the corresponding desktop provider.
    return sendBrowserCommand(
      control,
      request.service === 'browser.pagePromptAnswer'
        ? BACKEND_BROWSER_ANSWER
        : BACKEND_BROWSER_COMMAND,
      { ...request, caller: currentRpcCallRecord() },
      shutdown
    ) as ReturnType<BrowserServices[K]>
  }
  setManagedBrowserProfileDeleter((owner) =>
    call({ service: 'deleteManagedProfile', args: [owner] }).catch(() => {
      if (!shutdown.aborted) {
        console.warn('[browser] Could not remove a managed profile')
      }
    })
  )
  const identity: RuntimeBrowserIdentity = {
    get: () => call({ service: 'browser.identity.get', args: [] }),
    set: (...args) => call({ service: 'browser.identity.set', args })
  }
  return {
    answerPagePrompt: (...args) => call({ service: 'browser.pagePromptAnswer', args }),
    identity: () => identity,
    extensions: {
      list: (...args) => call({ service: 'browser.extensionList', args }),
      reload: (...args) => call({ service: 'browser.extensionReload', args })
    },
    supportsEngineCapability: (capability) =>
      capability === BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY ||
      capability === BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY
  }
}

export function backendBrowserCommands(
  control: Pick<BackendPortRpc, 'call'>,
  shutdown: AbortSignal,
  host?: RuntimeBrowserCommandHost,
  livePages?: ReadonlyMap<string, unknown>
): RuntimeBrowserCommands {
  async function forward(command: BrowserCommandName, args: unknown[]): Promise<unknown> {
    const bridgeCommandId = remoteCliBrowserCommandId()
    const kind = browserCommandArguments[command]
    let signal: AbortSignal | undefined
    let watch: Parameters<RuntimeBrowserCommands['browserGrabWatch']>[1] | undefined
    switch (kind) {
      case 'data':
      case 'host':
      case 'lifetime':
        break
      case 'caller': {
        // Goto receives the entire RPC context, including the runtime.
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The table identifies the second argument of browserGoto.
        const caller = args[1] as Parameters<RuntimeBrowserCommands['browserGoto']>[1]
        args[1] = { pairedDeviceId: caller?.pairedDeviceId, clientKind: caller?.clientKind }
        break
      }
      case 'options': {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Both options arguments have an optional signal.
        const options = args[1] as { signal?: AbortSignal } | undefined
        const { signal: cancel, ...data } = options ?? {}
        signal = cancel
        args[1] = data
        break
      }
      case 'signal':
        signal = args[1] instanceof AbortSignal ? args[1] : undefined
        args.length = 1
        break
      case 'admit':
        args.length = 1
        break
      case 'stream': {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The stream entry is browserScreencast.
        const [params, stream] = args as Parameters<RuntimeBrowserCommands['browserScreencast']>
        const {
          binaryControl: _binary,
          driverEvents: _driver,
          fileChoosers: _files,
          downloadCopyStreams: _copies,
          prints: _prints,
          clipboardViewerId: _viewer,
          ...data
        } = params
        const request: BrowserCommandRequest = {
          command,
          args: [data],
          caller: currentRpcCallRecord()
        }
        const streamSignal = stream.signal ? AbortSignal.any([shutdown, stream.signal]) : shutdown
        if (host) {
          throwIfSignalAborted(streamSignal)
          request.snapshot = await readBrowserHostSnapshot(
            host,
            command,
            data,
            livePages,
            streamSignal
          )
          throwIfSignalAborted(streamSignal)
        }
        return startBackendBrowserScreencast(control, shutdown, request, stream)
      }
      case 'watch': {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The watch entry is browserGrabWatch.
        const [, emit, cancel] = args as Parameters<RuntimeBrowserCommands['browserGrabWatch']>
        watch = emit
        signal = cancel
        args.length = 1
      }
    }
    // A pick waits minutes for a person, so it never takes an ordinary command slot.
    const longLived = watch !== undefined || command === 'browserGrabAwait'
    const method = longLived
      ? BACKEND_BROWSER_GRAB
      : kind === 'admit' || command === 'browserStop' || command === 'browserGrabCancel'
        ? BACKEND_BROWSER_ANSWER
        : BACKEND_BROWSER_COMMAND
    const request: BrowserCommandRequest = {
      bridgeCommandId,
      command,
      args,
      caller: currentRpcCallRecord(),
      automationId: hostedAutomationId.getStore()
    }
    const bridgeSignal = bridgeCommandId ? checkedBrowserCommandSignal(signal) : signal
    const lifetime = bridgeSignal ? AbortSignal.any([shutdown, bridgeSignal]) : shutdown
    if (host) {
      throwIfSignalAborted(lifetime)
      request.snapshot = await readBrowserHostSnapshot(
        host,
        command,
        args[0],
        livePages,
        lifetime,
        request.automationId !== undefined
      )
      throwIfSignalAborted(lifetime)
    }
    if (!watch) {
      return sendBrowserCommand(control, method, request, lifetime, { idleExempt: longLived })
    }
    const id = randomUUID()
    request.viewer = { id }
    guestDocumentViewers.set(id, watch)
    try {
      return await sendBrowserCommand(control, method, request, lifetime, { idleExempt: true })
    } catch (error) {
      if (lifetime.aborted) {
        return
      }
      throw error
    } finally {
      guestDocumentViewers.delete(id)
    }
  }

  const grab = backendBrowserGrab(forward)
  const target: RuntimeBrowserCommands = Object.create(null)
  return new Proxy(target, {
    get: (_, name) =>
      name === 'browserGrabSetMode' || name === 'browserGrabCancel'
        ? grab[name]
        : isBrowserCommandName(name)
          ? (...args: unknown[]) => forward(name, args)
          : undefined
  })
}
