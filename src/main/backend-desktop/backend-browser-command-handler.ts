import {
  browserHostUnavailable,
  type BrowserCommandRequest,
  type BrowserCommandReply
} from '../backend/backend-browser-commands'
import { BrowserError } from '../browser/browser-error'
import { assertTeamAllowsBrowserRpc } from '../browser/browser-team-policy'
import { runWithRequestedPageUrl } from '../browser/cdp/input/browser-expected-page-url'
import {
  browserCommandArguments,
  isBrowserCommandName,
  type BrowserCommandName
} from '../runtime/browser/commands/browser-command-arguments'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import { runWithBrowserRpcCall } from '../runtime/rpc/callers/active-call'

const policyOverrides: Partial<Record<BrowserCommandName, string>> = {
  browserCookieGet: 'browser.cookie.get',
  browserCookieSet: 'browser.cookie.set',
  browserCookieDelete: 'browser.cookie.delete',
  browserProceedCertificate: 'browser.certificate.proceed'
}

export async function handleBrowserCommand(
  params: unknown,
  signal: AbortSignal,
  load: () => Promise<RuntimeBrowserCommands>
): Promise<BrowserCommandReply> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the backend process owns the other end of this port.
  const { command, args, caller } = params as BrowserCommandRequest
  if (!isBrowserCommandName(command) || !Array.isArray(args)) {
    throw new Error('Invalid browser command')
  }
  try {
    signal.throwIfAborted()
    const method =
      policyOverrides[command] ?? `browser.${command[7].toLowerCase()}${command.slice(8)}`
    assertTeamAllowsBrowserRpc(method, caller?.caller)
    const kind = browserCommandArguments[command]
    if (
      kind === 'stream' ||
      kind === 'watch' ||
      kind === 'host' ||
      kind === 'options' ||
      kind === 'caller' ||
      command.startsWith('browserGrab')
    ) {
      browserHostUnavailable()
    }
    if (kind === 'signal') {
      args[1] = signal
    }
    const commands = await load()
    signal.throwIfAborted()
    assertTeamAllowsBrowserRpc(method, caller?.caller)
    const value: unknown = await runWithBrowserRpcCall(caller, signal, () =>
      runWithRequestedPageUrl(args[0], () => Reflect.apply(commands[command], commands, args))
    )
    return { ok: true, value }
  } catch (error) {
    if (error instanceof BrowserError) {
      return { ok: false, code: error.code, message: error.message, data: error.data }
    }
    throw error
  }
}
