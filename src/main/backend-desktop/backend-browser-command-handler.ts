import { checkHostedBridgeCommand, runHostedBridgeCommand } from './backend-bridge-commands'
import { checkHostedAutomation } from './backend-hosted-browser'
import {
  browserHostUnavailable,
  type BrowserServiceRequest,
  type BrowserCommandRequest,
  type BrowserCommandReply
} from '../backend/backend-browser-commands'
import { runDesktopBrowserScreencast } from './backend-browser-screencast'
import { runDesktopBrowserGrabWatch } from './backend-browser-grab'
import { acknowledgeBrowserScreencastFrame } from '../runtime/browser/screencast/browser-screencast-frame-credit'
import { respondToStreamedBrowserPagePrompt } from '../browser/guest-lifecycle/prompts/browser-page-prompts'
import { BrowserError } from '../browser/browser-error'
import { assertTeamAllowsBrowserRpc } from '../browser/browser-team-policy'
import { runWithRequestedPageUrl } from '../browser/cdp/input/browser-expected-page-url'
import {
  browserCommandArguments,
  isBrowserCommandName
} from '../runtime/browser/commands/browser-command-arguments'
import { browserRuntimeMethodName } from '../runtime/browser/commands/browser-runtime-method-name'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import { runWithBrowserRpcCall } from '../runtime/rpc/callers/active-call'

import { AsyncLocalStorage } from 'node:async_hooks'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import type { BrowserHostSnapshot } from '../backend/backend-browser-host'

import { getRuntimeBrowserExtensions } from '../runtime/browser/installation/runtime-browser-commands-factory'
import { hostIdentity } from '../runtime/rpc/methods/browser/browser-identity-rpc'
import { loadBrowserHub } from '../browser/hub/browser-hub-loader'
import { mainProcessState } from '../startup/main-process-state'

// A removal can arrive while the first start is still loading the hub.
const openings = new Set<{ id: string }>()
async function runBrowserService(request: BrowserServiceRequest, signal: AbortSignal) {
  if (request.service === 'startHost') {
    const sockets = mainProcessState.backend?.hostedBrowser
    if (!sockets) {
      browserHostUnavailable()
    }
    const opening = { id: request.args[0].environment.id }
    openings.add(opening)
    try {
      const [host] = await Promise.all([
        import('../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime'),
        loadBrowserHub()
      ])
      signal.throwIfAborted()
      if (!openings.has(opening)) {
        throw new Error('browser_client_host_pairing_changed')
      }
      return await host.startPairedRuntimeBrowserClientHost({
        isCurrent: () => openings.has(opening),
        ...request.args[0],
        sockets: {
          ...sockets,
          viewHost: request.args[1],
          viewer: request.args[2]
        }
      })
    } finally {
      openings.delete(opening)
    }
  }
  if (request.service === 'closeHost' || request.service === 'retireHost') {
    for (const opening of openings) {
      if (opening.id === request.args[0]) {
        openings.delete(opening)
      }
    }
    const { hasLoadedPairedRuntimeBrowserClientHosts } =
      await import('../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-state')
    if (!hasLoadedPairedRuntimeBrowserClientHosts()) {
      return false
    }
    const host =
      await import('../browser/client-hosts/lifecycle/paired-runtime-browser-client-host-runtime')
    signal.throwIfAborted()
    const [id, message] = request.args
    if (request.service === 'retireHost') {
      await host.retirePairedRuntimeBrowserClientHostEnvironment(
        id,
        new Error('Runtime environment transport was invalidated')
      )
      return
    }
    return host.closePairedRuntimeBrowserClientHostEnvironment(
      id,
      message ? new Error(message) : undefined
    )
  }
  if (request.service === 'deleteManagedProfile') {
    const [profiles] = await Promise.all([
      import('../browser/sessions/profiles/browser-managed-session-profiles'),
      loadBrowserHub()
    ])
    return profiles.deleteManagedBrowserProfile(...request.args)
  }
  assertTeamAllowsBrowserRpc(request.service, request.caller?.caller)
  switch (request.service) {
    case 'browser.screencast.ack':
      return acknowledgeBrowserScreencastFrame(...request.args)
    case 'browser.pagePromptAnswer': {
      const caller = request.caller?.caller
      if (caller?.kind !== 'paired-device' || caller.agent || caller.deviceId !== request.args[0]) {
        return 'rejected'
      }
      return respondToStreamedBrowserPagePrompt(...request.args)
    }
    case 'browser.identity.get':
      return hostIdentity().get()
    case 'browser.identity.set':
      return hostIdentity().set(...request.args)
    case 'browser.extensionList':
    case 'browser.extensionReload':
      await loadBrowserHub()
      signal.throwIfAborted()
      assertTeamAllowsBrowserRpc(request.service, request.caller?.caller)
      return request.service === 'browser.extensionList'
        ? getRuntimeBrowserExtensions().list(...request.args)
        : getRuntimeBrowserExtensions().reload(...request.args)
  }
  throw new Error('Invalid browser service')
}

function endBackendGrabs(): void {
  void import('./backend-browser-command-host')
    .then((host) => host.endBackendBrowserGrabs())
    .catch(() => console.warn('[browser] Could not end element picking'))
}

export const desktopBrowserCall = new AsyncLocalStorage<{
  snapshot: BrowserHostSnapshot
  control: BackendPortRpc
}>()

export async function handleBrowserCommand(
  params: unknown,
  signal: AbortSignal,
  connection: AbortSignal,
  load: () => Promise<RuntimeBrowserCommands>,
  control?: BackendPortRpc
): Promise<BrowserCommandReply> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the backend process owns the other end of this port.
  const request = params as BrowserCommandRequest | BrowserServiceRequest
  try {
    signal.throwIfAborted()
    if ('service' in request) {
      const value = await runWithBrowserRpcCall(request.caller, connection, () =>
        runBrowserService(request, signal)
      )
      return { ok: true, value }
    }
    const { command, args, caller, snapshot } = request
    if (!isBrowserCommandName(command) || !Array.isArray(args)) {
      throw new Error('Invalid browser command')
    }
    const method = browserRuntimeMethodName(command)
    assertTeamAllowsBrowserRpc(method, caller?.caller)
    const kind = browserCommandArguments[command]
    if (kind === 'host' || command === 'browserOpenUrlOnClient') {
      browserHostUnavailable()
    }
    if (kind === 'options') {
      const options = args[1]
      args[1] = { ...(options && typeof options === 'object' ? options : {}), signal }
    }
    if (kind === 'signal') {
      args[1] = signal
    }
    if (request.bridgeCommandId !== undefined) {
      checkHostedBridgeCommand(request.bridgeCommandId)
    }
    const commands = await load()
    signal.throwIfAborted()
    assertTeamAllowsBrowserRpc(method, caller?.caller)
    if (request.automationId) {
      checkHostedAutomation(request.automationId)
    }
    if (command === 'browserGrabSetMode') {
      // Listening again with the same function adds nothing.
      connection.addEventListener('abort', endBackendGrabs, { once: true })
    }
    const viewerCall =
      kind === 'stream'
        ? runDesktopBrowserScreencast
        : kind === 'watch'
          ? runDesktopBrowserGrabWatch
          : undefined
    const run = () =>
      runWithBrowserRpcCall(caller, connection, () =>
        runWithRequestedPageUrl(args[0], () =>
          viewerCall
            ? viewerCall(commands, request, control ?? browserHostUnavailable(), signal)
            : Reflect.apply(commands[command], commands, args)
        )
      )
    const execute = () =>
      control && snapshot ? desktopBrowserCall.run({ control, snapshot }, run) : run()
    const value: unknown = await (request.bridgeCommandId === undefined
      ? execute()
      : runHostedBridgeCommand(request.bridgeCommandId, execute))
    return { ok: true, value }
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
      return {
        ok: false,
        code: error.code,
        message: error.message,
        data: error instanceof BrowserError ? error.data : undefined
      }
    }
    throw error
  }
}
