import type { WebContents } from 'electron'
import { BrowserError } from '../../browser-error'

import type { CdpCommandSender } from '../debugger/cdp-command-sender'
import type { RefEntry } from '../snapshots/snapshot-engine'
import {
  UNLABELED_NAME,
  walkAXNodes,
  type AXNode,
  type SnapshotEntry
} from '../snapshots/snapshot-ax-tree-walk'
import type { CdpBridgeState } from './cdp-bridge-state'
import type { CdpDebuggerLifecycle } from '../debugger/cdp-debugger-lifecycle'
import type { CdpNavigationOperations } from './cdp-navigation-operations'

// Roles formatInteractiveRole renames; they rebind only to a unique live match.
// findOrdinalCandidates relies on this list being complete.
const UNIQUE_ONLY_RECOVERY_ROLES = new Set(['text input', 'number input', 'menu item', 'tree item'])

export class CdpRefResolution {
  constructor(
    private readonly bridgeState: CdpBridgeState,
    private readonly debuggerLifecycle: CdpDebuggerLifecycle,
    private readonly navigation: CdpNavigationOperations
  ) {}

  senderForRef(guest: WebContents, ref: RefEntry): CdpCommandSender {
    return ref.sessionId
      ? this.debuggerLifecycle.makeCdpSender(guest, ref.sessionId)
      : this.debuggerLifecycle.makeCdpSender(guest)
  }

  async resolveRef(guest: WebContents, sender: CdpCommandSender, ref: string): Promise<RefEntry> {
    const tabId = this.bridgeState.resolveTabId(guest.id)
    const state = this.bridgeState.getOrCreateTabState(tabId)

    if (!state.snapshotResult) {
      throw new BrowserError(
        'browser_stale_ref',
        "No snapshot exists for this tab. Run 'orca snapshot' first."
      )
    }

    const entry = state.snapshotResult.refMap.get(ref)
    if (!entry) {
      throw new BrowserError(
        'browser_ref_not_found',
        `Element ref ${ref} was not found. Run 'orca snapshot' to see available refs.`
      )
    }

    // Child sessions have independent history; parent navigation IDs cannot validate their refs.
    if (!entry.sessionId) {
      const currentNavId = await this.navigation.getNavigationId(sender)
      if (state.navigationId && currentNavId !== state.navigationId) {
        state.snapshotResult = null
        state.navigationId = null
        throw new BrowserError(
          'browser_stale_ref',
          "The page has navigated since the last snapshot. Run 'orca snapshot' to get fresh refs."
        )
      }
    }

    const refSender = entry.sessionId
      ? this.debuggerLifecycle.makeCdpSender(guest, entry.sessionId)
      : sender
    try {
      await refSender('DOM.describeNode', { backendNodeId: entry.backendDOMNodeId })
      return entry
    } catch {
      // Re-rendering can detach snapshot nodes; recover from the accessibility tree.
      const recovered = await this.tryRecoverRef(refSender, entry)
      if (recovered) {
        entry.backendDOMNodeId = recovered
        return entry
      }
      state.snapshotResult = null
      throw new BrowserError(
        'browser_stale_ref',
        `Element ${ref} no longer exists in the DOM. Run 'orca snapshot' to get fresh refs.`
      )
    }
  }

  /**
   * backendNodeId → Runtime objectId in ONE hop: DOM.resolveNode takes a backendNodeId
   * directly. DOM.requestNode does not — it wants a Runtime objectId, so the old two-hop
   * form (requestNode then resolveNode by nodeId) dies with "Invalid parameters" on
   * current Chromium. Proven by CDP probe against a live page (voice click loop).
   */
  async resolveNodeObjectId(sender: CdpCommandSender, backendNodeId: number): Promise<string> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DOM.resolveNode's wire shape is fixed; object.objectId is present on success.
    const { object } = (await sender('DOM.resolveNode', { backendNodeId })) as {
      object: { objectId: string }
    }
    return object.objectId
  }

  async scrollIntoView(sender: CdpCommandSender, backendNodeId: number): Promise<void> {
    const objectId = await this.resolveNodeObjectId(sender, backendNodeId)
    await sender('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: `function() { this.scrollIntoView({ block: 'center', inline: 'center' }); }`
    })
  }

  async getElementCenter(
    sender: CdpCommandSender,
    backendNodeId: number
  ): Promise<{ cx: number; cy: number }> {
    const { model } = (await sender('DOM.getBoxModel', { backendNodeId })) as {
      model: { content: number[] }
    }
    const [x1, y1, , , x3, y3] = model.content
    return { cx: (x1 + x3) / 2, cy: (y1 + y3) / 2 }
  }

  private async getIframeOffset(
    guest: WebContents,
    sessionId: string
  ): Promise<{ offsetX: number; offsetY: number }> {
    const tabId = this.bridgeState.resolveTabId(guest.id)
    const state = this.bridgeState.getOrCreateTabState(tabId)
    const parentSender = this.debuggerLifecycle.makeCdpSender(guest)

    for (const [targetId, sid] of state.iframeSessions) {
      if (sid === sessionId) {
        try {
          const { targetInfo } = (await parentSender('Target.getTargetInfo', {
            targetId
          })) as { targetInfo: { url?: string } }

          const targetUrl = targetInfo?.url

          const { result } = (await parentSender('Runtime.evaluate', {
            expression: `(() => {
              const frames = document.querySelectorAll('iframe, frame');
              const rects = [];
              for (const f of frames) {
                const rect = f.getBoundingClientRect();
                rects.push({ x: rect.x, y: rect.y, src: f.src || '' });
              }
              return JSON.stringify(rects);
            })()`,
            returnByValue: true
          })) as { result: { value: string } }

          const rects = JSON.parse(result.value) as { x: number; y: number; src: string }[]

          if (targetUrl) {
            for (const rect of rects) {
              if (rect.src === targetUrl) {
                return { offsetX: rect.x, offsetY: rect.y }
              }
            }
            // Redirects can change the target URL while preserving the iframe’s origin.
            try {
              const targetOrigin = new URL(targetUrl).origin
              for (const rect of rects) {
                if (rect.src && new URL(rect.src).origin === targetOrigin) {
                  return { offsetX: rect.x, offsetY: rect.y }
                }
              }
            } catch {
              // Invalid URLs still allow the single-iframe fallback.
            }
          }

          if (rects.length === 1) {
            return { offsetX: rects[0].x, offsetY: rects[0].y }
          }
        } catch {
          // If discovery fails, keep local coordinates as a best-effort fallback.
        }
        break
      }
    }

    return { offsetX: 0, offsetY: 0 }
  }

  // Input events use parent-page coordinates; iframe node geometry is frame-local.
  async getPageCoordinates(
    guest: WebContents,
    refEntry: RefEntry,
    localCx: number,
    localCy: number
  ): Promise<{ cx: number; cy: number }> {
    if (!refEntry.sessionId) {
      return { cx: localCx, cy: localCy }
    }
    const { offsetX, offsetY } = await this.getIframeOffset(guest, refEntry.sessionId)
    return { cx: localCx + offsetX, cy: localCy + offsetY }
  }

  // Re-bind by role, name and the snapshot ordinal within the ref's frame.
  private async tryRecoverRef(sender: CdpCommandSender, entry: RefEntry): Promise<number | null> {
    // A name match carries no identity for an unlabeled control.
    if (entry.name === UNLABELED_NAME) {
      return null
    }
    const uniqueOnly = UNIQUE_ONLY_RECOVERY_ROLES.has(entry.role)
    if (uniqueOnly && entry.nth !== undefined) {
      return null
    }
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getFullAXTree returns { nodes: AXNode[] }, the shape buildSnapshot reads.
      const { nodes } = (await sender('Accessibility.getFullAXTree')) as { nodes: AXNode[] }
      if (uniqueOnly) {
        const match = findUniqueSnapshotMatch(nodes, entry)
        return match !== null && (await isLiveNode(sender, match)) ? match : null
      }
      for (const backendNodeId of findOrdinalCandidates(nodes, entry)) {
        if (await isLiveNode(sender, backendNodeId)) {
          return backendNodeId
        }
      }
    } catch {
      // The accessibility tree may be unavailable during recovery.
    }
    return null
  }
}

async function isLiveNode(sender: CdpCommandSender, backendNodeId: number): Promise<boolean> {
  try {
    await sender('DOM.describeNode', { backendNodeId })
    return true
  } catch {
    return false
  }
}

// Counts with the snapshot's own walk so a same-named control it never ref'd (inside a heading or a
// named control) cannot stand in for a removed one.
function findUniqueSnapshotMatch(nodes: AXNode[], entry: RefEntry): number | null {
  const walked: SnapshotEntry[] = []
  walkAXNodes(nodes, 0, walked, () => 0)
  let match: SnapshotEntry | undefined
  for (const candidate of walked) {
    if (candidate.ref && candidate.role === entry.role && candidate.name === entry.name) {
      if (match) {
        return null
      }
      match = candidate
    }
  }
  return match?.backendDOMNodeId || null
}

// Ordinal roles keep their raw AX role and name in the snapshot.
function findOrdinalCandidates(nodes: AXNode[], entry: RefEntry): number[] {
  const matches: number[] = []
  for (const node of nodes) {
    if (
      !node.ignored &&
      node.backendDOMNodeId &&
      node.role?.value === entry.role &&
      node.name?.value === entry.name
    ) {
      matches.push(node.backendDOMNodeId)
    }
  }
  const target = matches[(entry.nth ?? 1) - 1]
  return target === undefined ? matches : [target, ...matches]
}
