import {
  browserHostUnavailable,
  type BrowserServiceRequest,
  type BrowserCommandRequest,
  type BrowserCommandReply
} from '../backend/backend-browser-commands'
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
import {
  getBrowserIdentityModeStatus,
  setBrowserIdentityMode
} from '../browser/identity/mode/browser-identity-mode-store'
import { loadBrowserHub } from '../browser/hub/browser-hub-loader'

async function runBrowserService(request: BrowserServiceRequest, signal: AbortSignal) {
  if (request.service === 'deleteManagedProfile') {
    const [profiles] = await Promise.all([
      import('../browser/sessions/profiles/browser-managed-session-profiles'),
      loadBrowserHub()
    ])
    return profiles.deleteManagedBrowserProfile(...request.args)
  }
  assertTeamAllowsBrowserRpc(request.service, request.caller?.caller)
  switch (request.service) {
    case 'browser.identity.get':
      return getBrowserIdentityModeStatus()
    case 'browser.identity.set':
      return setBrowserIdentityMode(...request.args)
    case 'browser.extensionList':
    case 'browser.extensionReload':
      await loadBrowserHub()
      signal.throwIfAborted()
      assertTeamAllowsBrowserRpc(request.service, request.caller?.caller)
      return request.service === 'browser.extensionList'
        ? getRuntimeBrowserExtensions().list(...request.args)
        : getRuntimeBrowserExtensions().reload(...request.args)
    default:
      throw new Error('Invalid browser service')
  }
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
    if (
      kind === 'stream' ||
      kind === 'watch' ||
      kind === 'host' ||
      command === 'browserOpenUrlOnClient' ||
      command.startsWith('browserGrab')
    ) {
      browserHostUnavailable()
    }
    if (kind === 'options') {
      const options = args[1]
      args[1] = { ...(options && typeof options === 'object' ? options : {}), signal }
    }
    if (kind === 'signal') {
      args[1] = signal
    }
    const commands = await load()
    signal.throwIfAborted()
    assertTeamAllowsBrowserRpc(method, caller?.caller)
    const run = () =>
      runWithBrowserRpcCall(caller, connection, () =>
        runWithRequestedPageUrl(args[0], () => Reflect.apply(commands[command], commands, args))
      )
    const value: unknown = await (control && snapshot
      ? desktopBrowserCall.run({ control, snapshot }, run)
      : run())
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
