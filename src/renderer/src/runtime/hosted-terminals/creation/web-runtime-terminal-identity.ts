import { isTerminalHandle } from '../../../../../shared/terminal/terminal-handle-prefix'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { CreatedAgentTerminalIdentity } from './terminal-create-contracts'

export function createdTerminalLeafId(terminal: CreatedAgentTerminalIdentity): string | undefined {
  const pane = parsePaneKey(terminal.paneKey ?? '')
  return pane && pane.tabId === terminal.tabId ? pane.leafId : undefined
}

function launchHandle(value: unknown): string | undefined {
  return typeof value === 'string' && isTerminalHandle(value) ? value : undefined
}

/** Decode only the host terminal coordinates consumed by the paired renderer. */
export function readCreatedAgentTerminalIdentity(value: unknown): {
  terminal: CreatedAgentTerminalIdentity
} {
  if (typeof value !== 'object' || value === null || !('terminal' in value)) {
    throw new Error('Host returned an invalid agent terminal result')
  }
  const terminal = value.terminal
  if (typeof terminal !== 'object' || terminal === null) {
    throw new Error('Host returned an invalid agent terminal identity')
  }
  const tabId = 'tabId' in terminal ? terminal.tabId : undefined
  const paneKey = 'paneKey' in terminal ? terminal.paneKey : undefined
  if (
    (tabId !== undefined && typeof tabId !== 'string') ||
    (paneKey !== undefined && paneKey !== null && typeof paneKey !== 'string')
  ) {
    throw new Error('Host returned invalid agent terminal coordinates')
  }
  // A replay confirms creation, but its saved handle can now belong to a woken process.
  const fresh = 'disposition' in value && value.disposition === 'created'
  const handle = fresh && 'handle' in terminal ? launchHandle(terminal.handle) : undefined
  return { terminal: { tabId, paneKey, launchHandle: handle } }
}

export function readLegacyAgentTerminalIdentity(value: unknown): {
  terminal: CreatedAgentTerminalIdentity
} {
  const tab = typeof value === 'object' && value !== null && 'tab' in value ? value.tab : null
  if (!tab || typeof tab !== 'object' || !('id' in tab) || typeof tab.id !== 'string') {
    throw new Error('Host returned an invalid terminal tab')
  }
  const leafId = 'leafId' in tab ? tab.leafId : undefined
  if (leafId !== undefined && typeof leafId !== 'string') {
    throw new Error('Host returned an invalid terminal leaf')
  }
  const ready = 'status' in tab && tab.status === 'ready'
  const handle = ready && 'terminal' in tab ? launchHandle(tab.terminal) : undefined
  return { terminal: { tabId: tab.id, leafId, launchHandle: handle } }
}
