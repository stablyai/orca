import type { TabReference } from '../../../../src/shared/tab-reference/tab-reference'
import type { MobileSessionTab } from './mobile-session-tabs'

const kindForType = {
  terminal: 'terminal',
  'agent-session': 'chat',
  browser: 'browser',
  file: 'editor',
  markdown: 'editor'
} as const

const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

/** Consume only host-attested identity; row ids, aliases and parent handles are not proof. */
export function mobileTabReference<
  T extends { type: MobileSessionTab['type']; tabReference?: TabReference | null }
>(tab: T): TabReference | null {
  const reference = tab.tabReference
  if (!reference || reference.kind !== kindForType[tab.type] || !nonEmpty(reference.unifiedTabId)) {
    return null
  }
  if (reference.kind === 'chat' && !nonEmpty(reference.orcaSessionId)) {
    return null
  }
  return {
    unifiedTabId: reference.unifiedTabId,
    kind: reference.kind,
    ...(reference.kind === 'terminal' && nonEmpty(reference.terminalTabId)
      ? { terminalTabId: reference.terminalTabId }
      : {}),
    ...(reference.kind === 'chat' && nonEmpty(reference.orcaSessionId)
      ? { orcaSessionId: reference.orcaSessionId }
      : {}),
    ...(reference.kind === 'browser' && nonEmpty(reference.browserPageId)
      ? { browserPageId: reference.browserPageId }
      : {}),
    ...(reference.kind === 'editor' && nonEmpty(reference.filePath)
      ? { filePath: reference.filePath }
      : {})
  }
}
