import type { TabReference } from '../../../../src/shared/tab-reference/tab-reference'

export function tabReferencesEqual(
  a: TabReference | undefined,
  b: TabReference | undefined
): boolean {
  return (
    a?.unifiedTabId === b?.unifiedTabId &&
    a?.kind === b?.kind &&
    a?.terminalTabId === b?.terminalTabId &&
    a?.orcaSessionId === b?.orcaSessionId &&
    a?.browserPageId === b?.browserPageId &&
    a?.filePath === b?.filePath
  )
}

export function mobileFileTabsReadSameDocument(
  a: { relativePath?: string; diffSource?: string; oldPath?: string },
  b: { relativePath?: string; diffSource?: string; oldPath?: string }
): boolean {
  return (
    a.relativePath === b.relativePath && a.diffSource === b.diffSource && a.oldPath === b.oldPath
  )
}
