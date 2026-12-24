import type { RuntimeClient } from '../runtime/client'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import { explainRuntimeRefusal } from '../output/runtime-refusal-explanation'
import { RuntimeClientError } from '../runtime/connection/types'
import { SESSION_TABS_FOLDERS_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeTabGroupSet } from '../../shared/rpc-contract/workspace-layout/workspace-layout-tab-group-params'
import { errorMessage } from '../../shared/errors/error-message'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'

type TabTarget = { terminal: string } | { sessionId: string }

/** `--group <name>`; a blank one (an unset variable) fails rather than leaving the tab ungrouped. */
export function readGroupFlag(flags: Map<string, string | boolean>): string | undefined {
  return getPresentNonBlankStringFlag(flags, 'group')
}

/** Refuses before anything is created when the host does not let this caller group tabs: an
 *  older host, or a teammate's call, which the host does not offer tab groups. */
export function requireTabGroupSupport(capabilities: readonly string[]): void {
  if (!capabilities.includes(SESSION_TABS_FOLDERS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host does not let you group tabs (an older Orca, or a workspace shared with you), so nothing was created. Omit --group, or update Orca on the execution host.'
    )
  }
}

export async function setTabGroup(
  client: RuntimeClient,
  target: TabTarget,
  group: string | null
): Promise<RuntimeRpcSuccess<{ tabGroup: RuntimeTabGroupSet }>> {
  try {
    return await client.call<{ tabGroup: RuntimeTabGroupSet }>('layout.setTabGroup', {
      ...target,
      group
    })
  } catch (error) {
    throw explainRuntimeRefusal(error, describeTarget(target))
  }
}

function describeTarget(target: TabTarget): string {
  return 'terminal' in target ? `terminal ${target.terminal}` : `chat ${target.sessionId}`
}

/** After a create: the tab exists either way, so a failed grouping names it for a retry. */
export async function groupCreatedTab(
  client: RuntimeClient,
  flags: ReadonlyMap<string, string | boolean>,
  target: TabTarget,
  group: string
): Promise<RuntimeTabGroupSet> {
  try {
    return (await setTabGroup(client, target, group)).result.tabGroup
  } catch (error) {
    throw new RuntimeClientError(
      error instanceof RuntimeClientError ? error.code : 'runtime_error',
      `Created ${describeTarget(target)} but could not put it in group "${group}" (${errorMessage(error)}). Retry with: ${setGroupCommand(flags, target, group)}`
    )
  }
}

/** The set-group command for the tab, on the host this command reached, ready to paste. */
export function setGroupCommand(
  flags: ReadonlyMap<string, string | boolean>,
  target: TabTarget,
  group: string
): string {
  const server = followUpServerFlag(flags)
  return [
    resolveInvokedCliCommand(),
    ...('terminal' in target
      ? ['terminal', 'set-group', '--terminal', quoteCliCommandArgument(target.terminal)]
      : ['chat', 'set-group', '--session', quoteCliCommandArgument(target.sessionId)]),
    '--group',
    quoteCliCommandArgument(group),
    ...(server ? [server] : [])
  ].join(' ')
}

export function formatTabGroupSet(result: { tabGroup: RuntimeTabGroupSet }): string {
  return result.tabGroup.group === null
    ? `Removed tab ${result.tabGroup.tabId} from its group.`
    : `Put tab ${result.tabGroup.tabId} in group "${result.tabGroup.group}".`
}
