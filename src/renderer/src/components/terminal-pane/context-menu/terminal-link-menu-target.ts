import type { Terminal } from '@xterm/xterm'
import { useAppStore } from '@/store'
import { canOpenRemoteLinkInWorkspaceBrowser } from '@/lib/browser/workspace/workspace-browser-route-eligibility'
import {
  ownedExternalLinkTarget,
  type ExternalLinkMenuTarget
} from '@/components/link-actions/external-link-menu-model'
import { findHttpLinkAtTerminalPointer } from '../links/http/terminal-url-link-hit-testing'
import { readHoveredTerminalOscHttpLink } from '../links/terminal-osc-link-hover'
import { resolveTerminalHttpLinkSourceOwner } from '../links/http/terminal-http-link-source-owner'
import type { PtyTransport } from '../pty-transport/pty-transport-types'

/** The web link under a right-click, routed by the pane's owner so remote panes offer only reachable browsers. */
export function terminalLinkMenuTarget(
  terminal: Terminal,
  event: MouseEvent,
  transport: PtyTransport | undefined,
  worktreeId: string
): ExternalLinkMenuTarget | null {
  const url =
    findHttpLinkAtTerminalPointer(terminal, event) ??
    readHoveredTerminalOscHttpLink(terminal, event)
  const sourceOwner = resolveTerminalHttpLinkSourceOwner(transport)
  if (!url || sourceOwner.kind === 'unknown') {
    return null
  }
  return ownedExternalLinkTarget(url, {
    worktreeId,
    sourceOwner,
    canOpenOwnedBrowser: canOpenRemoteLinkInWorkspaceBrowser(
      useAppStore.getState(),
      worktreeId,
      sourceOwner
    )
  })
}
