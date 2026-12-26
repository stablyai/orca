import { EmulatorError } from '../../emulator/emulator-errors'
import type { EmulatorEndedSession } from '../../emulator/emulator-bridge'
import type { EmulatorTabRow } from '../../../shared/emulator/emulator-tab-contracts'
import { assertNoPinnedTab, closeEmulatorTabs, listEmulatorTabs } from './emulator-tabs'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-command-host'

export class RuntimeEmulatorTabCommands {
  constructor(private readonly host: RuntimeEmulatorCommandHost) {}

  async list(worktreeId?: string): Promise<{ tabs: EmulatorTabRow[] }> {
    const host = this.host.getEmulatorTabs?.()
    const tabs = host ? listEmulatorTabs(host, worktreeId) : []
    const sessions = tabs.length
      ? ((await this.host.getEmulatorBridge()?.listActiveSessions()) ?? [])
      : []
    const deviceOf = new Map(sessions.map((row) => [row.worktreeId, row.deviceUdid]))
    return {
      tabs: tabs.map((tab) => {
        const deviceUdid = deviceOf.get(tab.worktreeId)
        return deviceUdid ? { ...tab, deviceUdid } : tab
      })
    }
  }

  /** `worktreeIds`: the workspaces left with no emulator tab. */
  async close(
    worktreeId?: string,
    tabId?: string
  ): Promise<{ closedTabs: string[]; worktreeIds: string[] }> {
    const host = this.host.getEmulatorTabs?.()
    if (!host) {
      throw new Error('runtime_unavailable')
    }
    const tabs = listEmulatorTabs(host, worktreeId).filter((tab) => !tabId || tab.tabId === tabId)
    if (tabId && tabs.length === 0) {
      throw new EmulatorError(
        'tab_not_found',
        'No emulator tab with that id is open there. List them with `orca emulator tabs --worktree all`.'
      )
    }
    assertNoPinnedTab(tabs)
    const closedTabs = await closeEmulatorTabs(host, tabs)
    const worktreeIds = [...new Set(tabs.map((tab) => tab.worktreeId))].filter(
      (id) => listEmulatorTabs(host, id).length === 0
    )
    return { closedTabs, worktreeIds }
  }

  assertNonePinned(worktreeIds: readonly string[]): void {
    const host = this.host.getEmulatorTabs?.()
    if (host) {
      assertNoPinnedTab(worktreeIds.flatMap((worktreeId) => listEmulatorTabs(host, worktreeId)))
    }
  }

  async closeEnded(
    { closeTab }: { closeTab?: boolean },
    { worktreeIds }: EmulatorEndedSession
  ): Promise<{ closedTabs?: string[] }> {
    const host = this.host.getEmulatorTabs?.()
    if (!closeTab || !host) {
      return {}
    }
    const tabs = worktreeIds.flatMap((worktreeId) => listEmulatorTabs(host, worktreeId))
    return { closedTabs: await closeEmulatorTabs(host, tabs) }
  }
}
