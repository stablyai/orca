// The emulator tabs in main's layout, which the CLI lists, closes and places without a window.
import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
import { EmulatorError } from '../../emulator/emulator-errors'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { Tab } from '../../../shared/workspace-layout/tab-groups/tab-types'
import type { WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import type {
  EmulatorTabRow,
  EmulatorTabSplit
} from '../../../shared/emulator/emulator-tab-contracts'

export type EmulatorTabsHost = {
  /** Every workspace's saved tabs, over the machines whose layout this host owns. */
  savedTabs: () => Record<string, Tab[]>[]
  applyLayoutCommand: (command: WindowLayoutCommand) => Promise<LayoutApplyReply>
  terminalTab: (handle: string) => Promise<{ worktreeId: string; tabId: string }>
}

/** The saved tabs this host owns: a paired server's mirrored partition is that server's to change. */
export function ownedSavedTabs(
  store: Pick<RuntimeStore, 'getWorkspaceSessionHostIds' | 'getWorkspaceSession'>
): Record<string, Tab[]>[] {
  return (store.getWorkspaceSessionHostIds?.() ?? [])
    .filter((hostId) => parseExecutionHostId(hostId)?.kind !== 'runtime')
    .map((hostId) => store.getWorkspaceSession?.(hostId)?.unifiedTabs ?? {})
}

export function listEmulatorTabs(
  host: Pick<EmulatorTabsHost, 'savedTabs'>,
  worktreeId?: string
): Omit<EmulatorTabRow, 'deviceUdid'>[] {
  return host.savedTabs().flatMap((byWorktree) =>
    Object.entries(byWorktree).flatMap(([id, tabs]) =>
      worktreeId && id !== worktreeId
        ? []
        : tabs
            .filter((tab) => tab.contentType === 'simulator')
            .map((tab) => ({
              tabId: tab.id,
              worktreeId: id,
              title: tab.customLabel?.trim() || tab.label,
              ...(tab.isPinned ? { pinned: true as const } : {})
            }))
    )
  )
}

/** Run before ending a session or closing the first of several tabs, so a refusal changes nothing. */
export function assertNoPinnedTab(tabs: readonly Pick<EmulatorTabRow, 'pinned'>[]): void {
  if (tabs.some((tab) => tab.pinned)) {
    throw new EmulatorError(
      'tab_pinned',
      'An emulator tab is pinned, so nothing was stopped or closed. Unpin it in Orca first.'
    )
  }
}

/** Closes these tabs; one already gone counts as closed. */
export async function closeEmulatorTabs(
  host: Pick<EmulatorTabsHost, 'applyLayoutCommand'>,
  tabs: readonly Pick<EmulatorTabRow, 'tabId' | 'worktreeId'>[]
): Promise<string[]> {
  for (const { tabId, worktreeId } of tabs) {
    const reply = await host.applyLayoutCommand({
      type: 'closeTabs',
      workspace: worktreeId,
      tabIds: [tabId],
      refusePinned: true
    })
    // Pinned after assertNoPinnedTab passed: still not ours to close.
    const refusal = reply.ok ? reply.result.refused?.[0]?.code : reply.code
    if (refusal && refusal !== 'tab_not_found') {
      throw new Error(refusal)
    }
  }
  return tabs.map((tab) => tab.tabId)
}

export type EmulatorSplitRequest = {
  terminal?: string
  callerTerminal?: boolean
  direction?: 'horizontal' | 'vertical'
}

/** Where the emulator splits off: beside the terminal's group, else beside the active one. */
export async function resolveEmulatorTabSplit(
  host: Pick<EmulatorTabsHost, 'savedTabs' | 'terminalTab'>,
  worktreeId: string,
  { terminal, callerTerminal, direction }: EmulatorSplitRequest
): Promise<EmulatorTabSplit> {
  const side = direction === 'horizontal' ? 'down' : 'right'
  if (!terminal) {
    return { direction: side }
  }
  const shown = await host.terminalTab(terminal).catch((error: unknown) => {
    if (callerTerminal) {
      return null
    }
    throw error
  })
  if (shown?.worktreeId !== worktreeId) {
    if (callerTerminal) {
      return { direction: side }
    }
    throw new EmulatorError(
      'terminal_not_in_workspace',
      'That terminal is in another workspace, so the emulator cannot open beside it.'
    )
  }
  const beside = host
    .savedTabs()
    .flatMap((byWorktree) => byWorktree[worktreeId] ?? [])
    .find((tab) => tab.entityId === shown.tabId || tab.id === shown.tabId)
  return { direction: side, ...(beside ? { besideGroupId: beside.groupId } : {}) }
}
