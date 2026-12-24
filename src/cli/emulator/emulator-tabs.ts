import type { CommandHandler } from '../dispatch/dispatch'
import type { EmulatorTabRow } from '../../shared/emulator/emulator-tab-contracts'
import {
  EMULATOR_EXCLUSIVE_ATTACH_CAPABILITY,
  EMULATOR_TABS_CAPABILITY
} from '../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { getOptionalStringFlag, getPresentStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { readReachableCliStatus } from '../runtime/status/reachable-cli-status'
import { resolveTerminalReference } from '../tab-reference/copied-tab-reference'
import { getEmulatorWorktreeSelector } from './emulator-command-target'

type Flags = Map<string, string | boolean>

async function hostLacks(client: RuntimeClient, capability: string): Promise<boolean> {
  const { runtime } = (await readReachableCliStatus(client)).result
  return runtime.reachable && !runtime.capabilities?.includes(capability)
}

/** An older host drops params it does not know and would report a success that did not happen. */
async function requireTabsSupport(client: RuntimeClient, what: string): Promise<void> {
  if (await hostLacks(client, EMULATOR_TABS_CAPABILITY)) {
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

/** Attach's `--share` and `--split` params; only a `--split` that an older host would ignore is refused. */
export async function getAttachPlacementParams(flags: Flags, client: RuntimeClient) {
  const exclusive = flags.get('share') !== true
  const wantsSplit = flags.get('split') === true
  const direction = getOptionalStringFlag(flags, 'direction')
  if (direction !== undefined && direction !== 'horizontal' && direction !== 'vertical') {
    throw new RuntimeClientError('invalid_argument', '--direction must be horizontal or vertical')
  }
  const named = getPresentStringFlag(flags, 'terminal')
  if (!wantsSplit && (direction || named)) {
    throw new RuntimeClientError('invalid_argument', '--direction and --terminal need --split')
  }
  if (wantsSplit) {
    await requireTabsSupport(client, '--split')
  }
  // Older hosts always shared the device, so a plain attach still works there.
  if (exclusive && (await hostLacks(client, EMULATOR_EXCLUSIVE_ATTACH_CAPABILITY))) {
    console.error(
      'Note: this Orca host is too old to check whether another workspace is using the device, so it may be shared.'
    )
  }
  if (!wantsSplit) {
    return { exclusive }
  }
  const caller = client.isRemote ? undefined : process.env.ORCA_TERMINAL_HANDLE?.trim()
  const terminal = named
    ? { terminal: await resolveTerminalReference(client, named) }
    : caller
      ? { terminal: caller, callerTerminal: true }
      : {}
  return { exclusive, split: { ...terminal, ...(direction ? { direction } : {}) } }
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
                `${tab.tabId}  ${tab.title}  ${tab.deviceUdid ?? 'no device attached'}  ${tab.worktreeId}`
            )
            .join('\n')
    )
  },
  'emulator close-tab': async ({ flags, client, cwd, json }) => {
    const tab = getPresentStringFlag(flags, 'tab')
    const worktree = await getEmulatorWorktreeSelector(flags, cwd, client)
    if (!tab && !worktree) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Name the tab or its workspace: pass a tab id from `orca emulator tabs --worktree all`, or --worktree.'
      )
    }
    await requireTabsSupport(client, 'emulator close-tab')
    // A tab id names one tab anywhere; only an explicit --worktree narrows it.
    const scoped = !tab || flags.has('worktree')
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
