import { Component, type ReactNode, type RefObject } from 'react'
import {
  cancelPaneMotion,
  holdPaneSize,
  queuePaneMotion,
  revealPane,
  type PaneFrame,
  unfoldPane
} from '@/lib/pane-manager/pane-layout/pane-motion'
import { readPrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'

type Props = {
  rootRef: RefObject<HTMLDivElement | null>
  enabled: boolean
  groups: ReadonlyMap<string, unknown>
  expanded?: string
  children: ReactNode
}

type Change =
  | { kind: 'expand'; groupId: string; panel: DOMRect; body: DOMRect }
  | { kind: 'restore' | 'split'; groupId: string }

function groupBody(root: HTMLElement, id: string): HTMLElement | null {
  return root.querySelector(`[data-tab-group-body-id="${CSS.escape(id)}"]`)
}

// Chats live outside the workspace surface. Match both owners by their body anchors.
// A shown host is told by `inert`: every menu and dialog takes its `aria-hidden="false"` away.
function* retainedHosts(root: HTMLElement): Generator<[HTMLElement, HTMLElement]> {
  const bodies = new Map(
    Array.from(
      root.querySelectorAll<HTMLElement>('[data-tab-group-body-id]'),
      (body) => [body.dataset.tabGroupBodyId, body] as const
    )
  )
  for (const host of root.ownerDocument.querySelectorAll<HTMLElement>(
    '[data-retained-pane-host]:not([inert])'
  )) {
    const body = bodies.get(host.dataset.retainedGroupId)
    if (body) {
      yield [host, body]
    }
  }
}

// The composer follows the live width. Terminals need a single grid fit at the final size.
function expandHost(host: HTMLElement, from: DOMRect, to: DOMRect): PaneFrame {
  if (host.hasAttribute('data-terminal-overlay-tab-id')) {
    return revealPane(host, from, 'content', to)
  }
  return [
    host,
    {
      width: `${from.width}px`,
      height: `${from.height}px`,
      translate: `${from.left - to.left}px ${from.top - to.top}px`
    },
    { width: `${to.width}px`, height: `${to.height}px`, translate: '0px 0px' }
  ]
}

export class TabGroupMotion extends Component<Props> {
  getSnapshotBeforeUpdate(previous: Props): Change | null {
    const { enabled, groups, expanded, rootRef } = this.props
    if (
      !enabled ||
      !previous.enabled ||
      (groups === previous.groups && expanded === previous.expanded) ||
      readPrefersReducedMotion()
    ) {
      return null
    }
    if (expanded !== previous.expanded) {
      if (!expanded && previous.expanded) {
        return { kind: 'restore', groupId: previous.expanded }
      }
      const root = rootRef.current
      if (expanded && root) {
        cancelPaneMotion(root)
        const body = groupBody(root, expanded)
        const from = body?.parentElement?.getBoundingClientRect()
        if (body && from?.width && from.height) {
          return {
            kind: 'expand',
            groupId: expanded,
            panel: from,
            body: body.getBoundingClientRect()
          }
        }
      }
    }
    if (!expanded && groups.size === previous.groups.size + 1) {
      for (const groupId of groups.keys()) {
        if (!previous.groups.has(groupId)) {
          return { groupId, kind: 'split' }
        }
      }
    }
    return null
  }

  componentDidUpdate(_previous: Props, _state: unknown, change: Change | null): void {
    const root = this.props.rootRef.current
    if (!change || !root) {
      return
    }
    queuePaneMotion(root, () => {
      const body = groupBody(root, change.groupId)
      const panel = body?.parentElement
      if (!body || !panel?.offsetWidth) {
        return []
      }
      if (change.kind === 'expand') {
        // Without CSS anchors the overlay still has its old size until ResizeObserver runs.
        const destination = body.getBoundingClientRect()
        const frames = [revealPane(panel, change.panel, 'anchor')]
        for (const [host, anchor] of retainedHosts(root)) {
          if (anchor === body) {
            frames.push(expandHost(host, change.body, destination))
          }
        }
        return frames
      }
      let scope: HTMLElement = root
      let target = panel
      if (change.kind === 'split') {
        const branch = panel.parentElement
        const split = branch?.parentElement
        if (!split?.matches('[data-group-split]')) {
          return []
        }
        const sibling =
          split.firstElementChild === branch ? split.lastElementChild : split.firstElementChild
        if (!(sibling instanceof HTMLElement)) {
          return []
        }
        scope = split
        target = sibling
      }
      const frames = unfoldPane(scope, target, '[data-group-split]')
      for (const [host, anchor] of retainedHosts(scope)) {
        if (
          host.hasAttribute('data-terminal-overlay-tab-id') &&
          host.firstElementChild instanceof HTMLElement
        ) {
          frames.push(holdPaneSize(host.firstElementChild, anchor.getBoundingClientRect()))
        }
      }
      return frames
    })
  }

  render(): ReactNode {
    return this.props.children
  }
}
