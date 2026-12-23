import { readCallerPaneKey } from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import {
  isBrowserTabSplitDirection,
  type BrowserTabSplitDirection
} from '../../shared/browser/workspaces/browser-tab-split-direction'
import { SESSION_TABS_OPEN_IN_SPLIT_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getPresentStringFlag } from './flags'

export type TabSplitParams = { split?: BrowserTabSplitDirection; callerPaneKey?: string }

export function getTabSplitFlag(
  flags: Map<string, string | boolean>
): BrowserTabSplitDirection | undefined {
  const split = getPresentStringFlag(flags, 'split')
  if (split !== undefined && !isBrowserTabSplitDirection(split)) {
    throw new RuntimeClientError('invalid_argument', '--split must be right, left, down, or up')
  }
  return split
}

/** `--split` for a host that honours it: an older one strips the field and opens a plain tab. */
export async function tabSplitParams(
  client: Pick<RuntimeClient, 'call'>,
  split: BrowserTabSplitDirection | undefined,
  hostCapabilities?: readonly string[]
): Promise<TabSplitParams> {
  if (!split) {
    return {}
  }
  const capabilities =
    hostCapabilities ?? (await client.call<RuntimeStatus>('status.get')).result.capabilities
  if (!capabilities?.includes(SESSION_TABS_OPEN_IN_SPLIT_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca host does not support --split on this command and would open a plain tab instead. Nothing was opened. Update Orca on the execution host, or omit --split.'
    )
  }
  const callerPaneKey = readCallerPaneKey(process.env)
  return { split, ...(callerPaneKey ? { callerPaneKey } : {}) }
}
