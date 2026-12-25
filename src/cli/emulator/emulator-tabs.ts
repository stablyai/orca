import type { CommandHandler } from '../dispatch/dispatch'
import type { EmulatorTabRow } from '../../shared/emulator/emulator-tab-contracts'
import { EMULATOR_TABS_CAPABILITY } from '../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { getOptionalStringFlag, getPresentStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { readReachableCliStatus } from '../runtime/status/reachable-cli-status'
import { resolveTerminalReference } from '../tab-reference/copied-tab-reference'
import { getEmulatorWorktreeSelector } from './emulator-command-target'

type Flags = Map<string, string | boolean>

/** An older host drops params it does not know and would report a success that did not happen. */
async function requireTabsSupport(client: RuntimeClient, what: string): Promise<void> {
  const { runtime } = (await readReachableCliStatus(client)).result
  if (runtime.reachable && !runtime.capabilities?.includes(EMULATOR_TABS_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      `This Orca host does not support ${what}. Update Orca on it and retry.`
    )
  }
}

/** `--close-tab` for kill and shutdown. */
export async function getCloseTabParam(
  flags: Flags,
  client: RuntimeClient
): Promise<{ closeTab?: true }> {
  if (flags.get('close-tab') !== true) {
    return {}
  }
  await requireTabsSupport(client, '--close-tab')
  return { closeTab: true }
}

/** Attach's `--split` params. */
export async function getAttachSplitParam(flags: Flags, client: RuntimeClient) {
  const direction = getOptionalStringFlag(flags, 'direction')
  if (direction !== undefined && direction !== 'horizontal' && direction !== 'vertical') {
    throw new RuntimeClientError('invalid_argument', '--direction must be horizontal or vertical')
  }
  const named = getPresentStringFlag(flags, 'terminal')
  if (flags.get('split') !== true) {
    if (direction || named) {
      throw new RuntimeClientError('invalid_argument', '--direction and --terminal need --split')
    }
    return {}
  }
  await requireTabsSupport(client, '--split')
  const caller = client.isRemote ? undefined : process.env.ORCA_TERMINAL_HANDLE?.trim()
  const terminal = named
    ? { terminal: await resolveTerminalReference(client, named) }
    : caller
      ? { terminal: caller, callerTerminal: true }
      : {}
  return { split: { ...terminal, ...(direction ? { direction } : {}) } }
}

export const EMULATOR_TAB_HANDLERS: Record<string, CommandHandler> = {
  'emulator tabs': async ({ flags, client, cwd, json }) => {
    await requireTabsSupport(client, 'emulator tabs')
    const res = await client.call<{ tabs: EmulatorTabRow[] }>('emulator.listTabs', {
      worktree: await getEmulatorWorktreeSelector(flags, cwd, client)
    })
    printResult(res, json, ({ tabs }) =>
      tabs.length === 0
        ? 'No emulator tabs open.'
        : tabs
            .map(
              (tab) =>
                `${tab.tabId}  ${tab.title}  ${tab.deviceUdid ?? 'no device attached'}  ${tab.worktreeId}${tab.pinned ? '  pinned' : ''}`
            )
            .join('\n')
    )
  },
  'emulator close-tab': async ({ flags, client, cwd, json }) => {
    const tab = getPresentStringFlag(flags, 'tab')
    // A tab id names one tab anywhere; only an explicit --worktree narrows it, so an
    // unscoped close never resolves (or fails on) the current folder's workspace.
    const scoped = !tab || flags.has('worktree')
    const worktree = scoped ? await getEmulatorWorktreeSelector(flags, cwd, client) : undefined
    if (!tab && !worktree) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Name the tab or its workspace: pass a tab id from `orca emulator tabs --worktree all`, or --worktree.'
      )
    }
    await requireTabsSupport(client, 'emulator close-tab')
    const res = await client.call<{ closedTabs: string[] }>('emulator.closeTab', {
      ...(tab ? { tab } : {}),
      ...(scoped ? { worktree } : {})
    })
    printResult(res, json, ({ closedTabs }) =>
      closedTabs.length === 0
        ? 'No emulator tab was open.'
        : `Closed ${closedTabs.length === 1 ? 'the emulator tab' : `${closedTabs.length} emulator tabs`}.`
    )
  }
}
