import { getOptionalStringFlag, getPresentNonBlankStringFlag } from '../../arguments/flags'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError } from '../../runtime/connection/types'
import { getTerminalHandle } from '../../terminals/terminal-selector'
import { wasForeignTerminalHandleDropped } from '../../runtime/connection/runtime-source-fence'
import { hasStructuredSessionMarker } from '../../../shared/agent-launch/environment/structured-session-marker'
import { readCallerPaneKey } from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import {
  injectedSessionAddress,
  readInjectedAgentSessionId
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { sessionAddressForHost } from './session-caller-flags'
import {
  AUTOMATION_COORDINATOR_PREFIX,
  isAutomationCoordinatorAddress
} from '../../../shared/orchestration/automation-coordinator'

// --worktree/--terminal name the command's target, possibly on another host; only the caller's cwd scopes inference.
const callerScopeFlags = (): Map<string, string | boolean> => new Map()

/** undefined delegates caller identity to the injected session; the host resolves /clear addresses. */
export async function resolveOrchestrationTerminalHandle(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient,
  flagName: 'from' | 'terminal',
  options: { validateEnvHandle?: boolean } = {}
): Promise<string | undefined> {
  // CLI entry already fences caller flags using the command spec.
  const explicit = getPresentNonBlankStringFlag(flags, flagName)
  const sessionId = readInjectedAgentSessionId()
  if (explicit?.startsWith(AUTOMATION_COORDINATOR_PREFIX)) {
    return automationCallerOutsideOrca(explicit, flagName, sessionId)
  }
  if (sessionId) {
    return explicit ? sessionAddressForHost(explicit, sessionId) : undefined
  }
  if (explicit) {
    return explicit
  }
  const envHandle = process.env.ORCA_TERMINAL_HANDLE
  if (envHandle && envHandle.length > 0) {
    if (flagName === 'from' && options.validateEnvHandle) {
      // Shells can retain stale handles after remint; validate before embedding them in coordinator preambles.
      const live = await isLiveTerminalHandle(envHandle, client)
      if (!live) {
        const reminted = await resolveOrchestrationPaneTerminalHandle(client)
        if (reminted) {
          return reminted
        }
        throwNoActiveSenderTerminal()
      }
    }
    return envHandle
  }
  // Implicit guesses can select a sibling pane and consume its mail; identity-less sessions must refuse.
  if (hasStructuredSessionMarker()) {
    throw structuredSessionRefusal(flagName)
  }
  return await resolveImplicitOrchestrationCaller(cwd, client, flagName)
}

// terminal.show requires a PTY; resolveIdentity also recognizes structured workers without panes.
async function isLiveTerminalHandle(handle: string, client: RuntimeClient): Promise<boolean> {
  try {
    const response = await client.call<{ identity?: { live?: boolean } }>(
      'terminal.resolveIdentity',
      { terminal: handle }
    )
    const live = response.result?.identity?.live
    // An unrecognised shape is an older host answering something else, not a dead handle.
    return typeof live === 'boolean' ? live : await showResolvesTerminalHandle(handle, client)
  } catch (err) {
    if (isStaleTerminalIdentityError(err)) {
      return false
    }
    if (getClientErrorCode(err) === 'method_not_found') {
      // Hosts without the identity probe also predate structured workers, so terminal.show is sufficient.
      return await showResolvesTerminalHandle(handle, client)
    }
    throw err
  }
}

async function showResolvesTerminalHandle(handle: string, client: RuntimeClient): Promise<boolean> {
  try {
    await client.call('terminal.show', { terminal: handle })
    return true
  } catch (err) {
    if (isStaleTerminalIdentityError(err)) {
      return false
    }
    throw err
  }
}

function getClientErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') {
    return undefined
  }
  const code = (err as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function isStaleTerminalIdentityError(err: unknown): boolean {
  const code = getClientErrorCode(err)
  return code === 'terminal_handle_stale' || code === 'terminal_gone'
}

function isNoActiveTerminalError(err: unknown): boolean {
  return getClientErrorCode(err) === 'no_active_terminal'
}

async function resolveOrchestrationPaneTerminalHandle(
  client: RuntimeClient,
  options: { optional?: boolean } = {}
): Promise<string | undefined> {
  const paneKey = readCallerPaneKey(process.env)
  if (!paneKey) {
    return undefined
  }
  try {
    // Remint by pane key; focus-based fallback can select another caller.
    const response = await client.call<{ terminal: { handle: string } }>('terminal.resolvePane', {
      paneKey
    })
    return response.result.terminal.handle
  } catch (err) {
    if (
      isPaneRemintUnavailableError(err) ||
      (options.optional === true && isOptionalPaneRemintUnavailableError(err))
    ) {
      return undefined
    }
    throw err
  }
}

function isPaneRemintUnavailableError(err: unknown): boolean {
  const code = getClientErrorCode(err)
  const message = getClientErrorMessage(err)
  return (
    code === 'terminal_not_found' ||
    code === 'terminal_handle_stale' ||
    code === 'terminal_gone' ||
    message === 'terminal_not_found' ||
    message === 'terminal_handle_stale' ||
    message === 'terminal_gone'
  )
}

function isOptionalPaneRemintUnavailableError(err: unknown): boolean {
  return getClientErrorCode(err) === 'runtime_unavailable'
}

function getClientErrorMessage(err: unknown): string | undefined {
  if (err instanceof Error) {
    return err.message
  }
  if (!err || typeof err !== 'object') {
    return undefined
  }
  const message = (err as { message?: unknown }).message
  return typeof message === 'string' ? message : undefined
}

/** automation:<id> is for processes with no Orca terminal or chat; anything inside Orca must use its own identity. */
function automationCallerOutsideOrca(
  address: string,
  flagName: 'from' | 'terminal',
  sessionId: string | undefined
): string {
  if (
    sessionId ||
    process.env.ORCA_TERMINAL_HANDLE ||
    readCallerPaneKey(process.env) ||
    hasStructuredSessionMarker()
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${flagName} ${address} is only for a process with no Orca terminal or chat (a systemd unit, cron job or ` +
        'script). This command runs inside Orca, so omit it and act as yourself. No effects were applied.'
    )
  }
  if (!isAutomationCoordinatorAddress(address)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${flagName} ${address} is not a valid automation caller: use automation:<id>, where <id> is 1-64 ` +
        "letters, digits, '.', '_' or '-' and starts with a letter. No effects were applied."
    )
  }
  return address
}

export function orchestrationCallerLabel(handle: string | undefined): string {
  return handle ?? injectedSessionAddress() ?? 'unknown'
}

/** Named-run reads need no terminal lookup, but the host must still verify declared session lineage. */
export function runScopedSessionCaller(flags: Map<string, string | boolean>): string | undefined {
  const declared = getOptionalStringFlag(flags, 'from')
  const sessionId = readInjectedAgentSessionId()
  return declared && sessionId ? sessionAddressForHost(declared, sessionId) : undefined
}

export async function resolveCoordinatorTerminalHandle(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient
): Promise<string | undefined> {
  return await resolveOrchestrationTerminalHandle(flags, cwd, client, 'from', {
    validateEnvHandle: true
  })
}

async function resolveImplicitOrchestrationCaller(
  cwd: string,
  client: RuntimeClient,
  flagName: 'from' | 'terminal'
): Promise<string> {
  try {
    // An arbitrary active-terminal choice would let this command speak as a sibling worker.
    return await getTerminalHandle(callerScopeFlags(), cwd, client, {
      requireUnambiguous: true,
      purpose: 'orchestration-caller'
    })
  } catch (err) {
    if (!isNoActiveTerminalError(err)) {
      throw err
    }
    throwNoActiveSenderTerminal(flagName)
  }
}

// --from bypasses implicit resolution and could consume another pane's mailbox; never suggest it here.
function structuredSessionRefusal(flagName: 'from' | 'terminal'): RuntimeClientError {
  return new RuntimeClientError(
    'no_active_sender_terminal',
    `This chat session has no orchestration identity of its own, so --${flagName} cannot be inferred, ` +
      `and no terminal handle names it — every live handle belongs to a different pane, and passing one ` +
      `would consume that pane's mailbox. To start other work, put its task in --prompt on ` +
      `agent launch or worktree create --agent and follow it with agent read; otherwise tell the ` +
      `user this chat cannot send Orca mail.`
  )
}

export function throwNoActiveSenderTerminal(flagName: 'from' | 'terminal' = 'from'): never {
  // A dropped foreign handle is not an env filter's doing; say which Orca the terminal belongs to.
  if (wasForeignTerminalHandleDropped()) {
    throw new RuntimeClientError(
      'no_active_sender_terminal',
      'This terminal was opened by a different Orca than the one this command reached (for example, ' +
        'a WSL shell started from a Windows Orca pane), so its terminal handle means nothing here. ' +
        `Run the command from a terminal of the Orca you want to reach, or pass --${flagName} with ` +
        "your own terminal's handle on that Orca."
    )
  }
  // Lifecycle sends can refuse before the structured guard; distinguish missing identity from stale handles.
  if (hasStructuredSessionMarker() && !process.env.ORCA_TERMINAL_HANDLE) {
    throw structuredSessionRefusal(flagName)
  }
  // Codex sets CODEX_THREAD_ID after the env filter that can drop Orca identity (#25775).
  if (process.env.CODEX_THREAD_ID && !process.env.ORCA_TERMINAL_HANDLE) {
    throw new RuntimeClientError(
      'no_active_sender_terminal',
      'Codex ran this orchestration command without ORCA_TERMINAL_HANDLE. If Codex was started in ' +
        'an Orca terminal, its shell_environment_policy removed it, and relaunching the same way ' +
        'will not restore it. Start Codex by typing `codex` in an Orca terminal, or set ' +
        'inherit = "all" with include_only listing the variables to keep plus "ORCA_*". ' +
        `Pass --${flagName} only with your own terminal's handle — another pane's handle would act on ` +
        'its mailbox.'
    )
  }
  throw new RuntimeClientError(
    'no_active_sender_terminal',
    'Could not determine the calling terminal for this orchestration command. ' +
      `Pass --${flagName} with your own terminal's handle — another pane's handle would act on its mailbox — ` +
      'or run the command inside a live Orca terminal with ORCA_TERMINAL_HANDLE set. ' +
      `A process with no Orca terminal (a systemd unit, cron job or script) can pass --${flagName} automation:<id> ` +
      'to coordinate Runs whose mail stays in their inbox.'
  )
}
