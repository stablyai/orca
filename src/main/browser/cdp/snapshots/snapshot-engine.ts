import type { CdpCommandSender } from '../debugger/cdp-command-sender'
import type { BrowserSnapshotRef } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { walkAXNodes, type AXNode, type SnapshotEntry } from './snapshot-ax-tree-walk'
import { findCursorInteractiveElements } from './snapshot-cursor-interactive-elements'

export type RefEntry = {
  backendDOMNodeId: number
  role: string
  name: string
  sessionId?: string
  // One-based role/name occurrence within the ref's frame, set only when that frame has duplicates.
  nth?: number
}

export type SnapshotResult = {
  snapshot: string
  refs: BrowserSnapshotRef[]
  refMap: Map<string, RefEntry>
}

export async function buildSnapshot(
  sendCommand: CdpCommandSender,
  iframeSessions?: Map<string, string>,
  makeIframeSender?: (sessionId: string) => CdpCommandSender,
  /** AX subtrees (by backendDOMNodeId) omitted from the walk — e.g. xterm panes when
   *  snapshotting the main Orca window, whose scrollback would flood the tree. */
  excludeBackendNodeIds?: ReadonlySet<number>
): Promise<SnapshotResult> {
  await sendCommand('Accessibility.enable')
  const { nodes } = (await sendCommand('Accessibility.getFullAXTree')) as { nodes: AXNode[] }

  if (nodes.length === 0) {
    return { snapshot: '', refs: [], refMap: new Map() }
  }

  const entries: SnapshotEntry[] = []
  let refCounter = 1
  walkAXNodes(nodes, 0, entries, () => refCounter++, excludeBackendNodeIds)

  const cursorInteractiveEntries = await findCursorInteractiveElements(sendCommand, entries)
  for (const cie of cursorInteractiveEntries) {
    cie.ref = `@e${refCounter++}`
    entries.push(cie)
  }

  // Cross-origin iframe accessibility trees require their own CDP sessions.
  const iframeRefSessions = new Map<string, string>()
  if (iframeSessions && makeIframeSender && iframeSessions.size > 0) {
    for (const [_frameId, sessionId] of iframeSessions) {
      try {
        const iframeSender = makeIframeSender(sessionId)
        await iframeSender('Accessibility.enable')
        const { nodes: iframeNodes } = (await iframeSender('Accessibility.getFullAXTree')) as {
          nodes: AXNode[]
        }
        const startRef = refCounter
        walkAXNodes(iframeNodes, 1, entries, () => refCounter++, excludeBackendNodeIds)
        for (let i = startRef; i < refCounter; i++) {
          iframeRefSessions.set(`@e${i}`, sessionId)
        }
      } catch {
        // Iframe session may be stale — skip silently
      }
    }
  }

  const refMap = new Map<string, RefEntry>()
  const refs: BrowserSnapshotRef[] = []
  const lines: string[] = []

  const nameOccurrence = new Map<string, number>()
  // Recovery only reads the ref's own frame, so nth counts within that frame and stays unset when the
  // frame has one match. Frames are walked one after another, so the latest same-named ref shares
  // this ref's frame only when this ref is a duplicate there.
  const lastRefByName = new Map<string, RefEntry>()
  for (const entry of entries) {
    const indent = '  '.repeat(entry.depth)
    if (entry.ref) {
      const key = `${entry.role}:${entry.name}`
      let displayName = entry.name
      const nth = (nameOccurrence.get(key) ?? 0) + 1
      nameOccurrence.set(key, nth)
      if (nth > 1) {
        displayName = `${entry.name} (${ordinal(nth)})`
      }
      const refEntry: RefEntry = {
        backendDOMNodeId: entry.backendDOMNodeId,
        role: entry.role,
        name: entry.name,
        sessionId: iframeRefSessions.get(entry.ref)
      }
      const previous = lastRefByName.get(key)
      if (previous && previous.sessionId === refEntry.sessionId) {
        previous.nth ??= 1
        refEntry.nth = previous.nth + 1
      }
      lastRefByName.set(key, refEntry)
      lines.push(`${indent}[${entry.ref}] ${entry.role} "${displayName}"`)
      refs.push({ ref: entry.ref, role: entry.role, name: displayName })
      refMap.set(entry.ref, refEntry)
    } else {
      lines.push(`${indent}${entry.role} "${entry.name}"`)
    }
  }

  return { snapshot: lines.join('\n'), refs, refMap }
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`
}
