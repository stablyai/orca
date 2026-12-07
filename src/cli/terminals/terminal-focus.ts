import type { RuntimeTerminalFocus } from '../../shared/terminal/runtime/runtime-terminal-contracts'
import { TERMINAL_CLIENT_FOCUS_RUNTIME_CAPABILITY } from '../../shared/terminal/runtime-policy/terminal-runtime-capabilities'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readReachableCliStatus } from '../runtime/status/reachable-cli-status'
import {
  revealPairedTerminalOnClient,
  revealPairedTerminalOnLocalDesktop
} from './paired-terminal-desktop-reveal'
import { formatTerminalFocus } from './terminal-format'
import { getTerminalHandle } from './terminal-selector'

export const terminalFocusHandler: CommandHandler = async ({ flags, client, cwd, json }) => {
  const terminal = await getTerminalHandle(flags, cwd, client)
  const onClient = flags.has('on-client') ? getRequiredStringFlag(flags, 'on-client') : undefined
  if (onClient !== undefined) {
    const status = await readReachableCliStatus(client)
    if (!status.result.runtime.reachable) {
      throw new RuntimeClientError(
        'runtime_unavailable',
        'Orca could not verify --on-client support on the target host. Wait for the host to become reachable and retry.'
      )
    }
    const targetSupportsOnClient =
      status.result.runtime.capabilities?.includes(TERMINAL_CLIENT_FOCUS_RUNTIME_CAPABILITY) ===
      true
    if (!client.isRemote) {
      if (!targetSupportsOnClient) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Orca host does not support `terminal switch --on-client`. Update or restart Orca on this host and retry.'
        )
      }
      const result = await client.call<{ focus: RuntimeTerminalFocus }>(
        'terminal.focus',
        { terminal, navigation: 'host', onClient },
        { preflightRuntimeId: status.result.runtime.runtimeId }
      )
      printResult(result, json, formatTerminalFocus)
      return
    }
    // With --environment, try asking that server's own connected client first; if that client is
    // connected to this host instead (or the server predates --on-client), reveal through this host.
    let remoteResult: Awaited<
      ReturnType<typeof client.call<{ focus: RuntimeTerminalFocus }>>
    > | null = null
    if (targetSupportsOnClient) {
      try {
        remoteResult = await client.call<{ focus: RuntimeTerminalFocus }>(
          'terminal.focus',
          { terminal, navigation: 'host', onClient },
          { preflightRuntimeId: status.result.runtime.runtimeId }
        )
        if (remoteResult.result.focus.navigated === true) {
          printResult(remoteResult, json, formatTerminalFocus)
          return
        }
      } catch (error) {
        if (!(error instanceof RuntimeClientError && error.code === 'remote_runtime_unavailable')) {
          throw error
        }
      }
    }
    const revealed = await revealPairedTerminalOnClient(client, terminal, onClient)
    const result = remoteResult ?? revealed
    result.result.focus.navigated = revealed.result.focus.navigated
    if (revealed.result.focus.client) {
      result.result.focus.client = revealed.result.focus.client
    }
    printResult(result, json, formatTerminalFocus)
    return
  }
  const result = await client.call<{ focus: RuntimeTerminalFocus }>('terminal.focus', {
    terminal,
    navigation: 'host'
  })
  if (client.isRemote && result.result.focus.navigated === false) {
    result.result.focus.navigated = await revealPairedTerminalOnLocalDesktop(client, terminal)
  }
  printResult(result, json, formatTerminalFocus)
}
