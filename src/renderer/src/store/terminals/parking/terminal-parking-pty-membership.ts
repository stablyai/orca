import type { AppState } from '../../types'
import { getTerminalTab } from '../ownership/terminal-tab-owner-index'
import { parseRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'

const tabIdsByPtyId = new Map<string, Set<string>>()
const ptyIdsByTabId = new Map<string, Set<string>>()
const tabIdsByEnvironmentId = new Map<string, Set<string>>()

export const tabIdsOfPty = (ptyId: string): Iterable<string> => tabIdsByPtyId.get(ptyId) ?? []

export const tabIdsOfEnvironment = (environmentId: string): Iterable<string> =>
  tabIdsByEnvironmentId.get(environmentId) ?? []

/** Records the PTYs a tab can name now, in place of the ones it named before. */
export function replacePtyMembership(state: AppState, tabId: string): void {
  for (const ptyId of ptyIdsByTabId.get(tabId) ?? []) {
    const tabs = tabIdsByPtyId.get(ptyId)
    tabs?.delete(tabId)
    if (tabs?.size === 0) {
      tabIdsByPtyId.delete(ptyId)
    }
    const environmentId = parseRemoteRuntimePtyId(ptyId)?.environmentId
    if (environmentId) {
      const environmentTabs = tabIdsByEnvironmentId.get(environmentId)
      environmentTabs?.delete(tabId)
      if (environmentTabs?.size === 0) {
        tabIdsByEnvironmentId.delete(environmentId)
      }
    }
  }
  const tab = getTerminalTab(state.tabsByWorktree, tabId)
  if (!tab) {
    ptyIdsByTabId.delete(tabId)
    return
  }
  const layoutPtyIds = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {}
  const ptyIds = new Set([
    ...(tab.ptyId ? [tab.ptyId] : []),
    ...(state.ptyIdsByTabId[tabId] ?? []),
    ...Object.values(layoutPtyIds),
    ...(state.lastKnownRelayPtyIdByTabId[tabId] ? [state.lastKnownRelayPtyIdByTabId[tabId]] : [])
  ])
  ptyIdsByTabId.set(tabId, ptyIds)
  for (const ptyId of ptyIds) {
    let tabs = tabIdsByPtyId.get(ptyId)
    if (!tabs) {
      tabIdsByPtyId.set(ptyId, (tabs = new Set()))
    }
    tabs.add(tabId)
    const environmentId = parseRemoteRuntimePtyId(ptyId)?.environmentId
    if (environmentId) {
      let environmentTabs = tabIdsByEnvironmentId.get(environmentId)
      if (!environmentTabs) {
        tabIdsByEnvironmentId.set(environmentId, (environmentTabs = new Set()))
      }
      environmentTabs.add(tabId)
    }
  }
}
