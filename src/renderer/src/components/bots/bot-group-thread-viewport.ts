import {
  botGroupThreadNodePreview,
  botGroupTurnReplyText,
  findBotGroupThreadAncestorIds,
  type BotGroupThreadNode,
  type BotGroupThreadRoot
} from '../../../../shared/bots/bot-group'

export type TrackedReplyEntry = {
  key: string
  nodeId: string
  rootId: string
  authorName: string
  avatar: string | null
  topicPreview: string
}

export type MessagePlacement = {
  rootId: string
  parentId: string | null
  underMissingParent: boolean
  topicPreview: string
  authorName: string
}

export function collectBotReplies(forest: readonly BotGroupThreadRoot[]): TrackedReplyEntry[] {
  const entries: TrackedReplyEntry[] = []

  const visit = (
    nodes: readonly BotGroupThreadNode[],
    rootId: string,
    topicPreview: string
  ): void => {
    for (const node of nodes) {
      if (node.kind === 'turn') {
        const replyText = botGroupTurnReplyText(node.turn.reply, node.turn.answer)
        if (replyText) {
          entries.push({
            key: `turn:${node.turn.operationId}`,
            nodeId: node.id,
            rootId,
            authorName: node.turn.botName,
            avatar: node.turn.avatar ?? null,
            topicPreview
          })
        }
      } else if (
        node.kind === 'message' &&
        node.message.author.kind === 'bot' &&
        node.message.turns.length === 0
      ) {
        entries.push({
          key: `msg:${node.message.id}`,
          nodeId: node.message.id,
          rootId,
          authorName: node.message.author.name,
          avatar: null,
          topicPreview
        })
      }
      visit(node.children, rootId, topicPreview)
    }
  }

  for (const root of forest) {
    const topicPreview = botGroupThreadNodePreview(root)
    visit([root], root.id, topicPreview)
  }
  return entries
}

export function collectMessagePlacements(
  forest: readonly BotGroupThreadRoot[]
): Map<string, MessagePlacement> {
  const placements = new Map<string, MessagePlacement>()

  const visit = (
    nodes: readonly BotGroupThreadNode[],
    rootId: string,
    parentId: string | null,
    underMissingParent: boolean,
    topicPreview: string
  ): void => {
    for (const node of nodes) {
      if (node.kind === 'message') {
        const msg = node.message
        const authorName =
          msg.author.kind === 'owner' ? 'You' : (msg.turns[0]?.botName ?? msg.author.name)
        placements.set(msg.id, {
          rootId,
          parentId,
          underMissingParent,
          topicPreview,
          authorName
        })
      }
      visit(
        node.children,
        rootId,
        node.id,
        underMissingParent || node.kind === 'missing-parent',
        topicPreview
      )
    }
  }

  for (const root of forest) {
    const topicPreview = botGroupThreadNodePreview(root)
    visit([root], root.id, null, false, topicPreview)
  }
  return placements
}

export function findThreadNodeElement(scroller: HTMLElement, nodeId: string): HTMLElement | null {
  const escaped = CSS.escape(nodeId)
  const rawTurnId = nodeId.startsWith('turn:') ? nodeId.slice('turn:'.length) : nodeId
  const escapedTurnId = CSS.escape(rawTurnId)
  return (
    scroller.querySelector<HTMLElement>(`[data-thread-node-id="${escaped}"]`) ??
    scroller.querySelector<HTMLElement>(`[data-thread-primary-turn-node-id="${escaped}"]`) ??
    scroller.querySelector<HTMLElement>(`[data-thread-turn-id="${escapedTurnId}"]`)
  )
}

function visibleCollapsedAnchor(branchEl: HTMLElement): HTMLElement {
  return branchEl.querySelector<HTMLElement>(':scope > [data-thread-collapsed-pill]') ?? branchEl
}

function resolveVisibleViewportAnchor(
  scroller: HTMLElement,
  targetEl: HTMLElement,
  rootId: string,
  outermostCollapsedId?: string
): HTMLElement {
  let anchor = targetEl

  if (outermostCollapsedId) {
    const collapsedBranch = findThreadNodeElement(scroller, outermostCollapsedId)
    if (collapsedBranch) {
      anchor = visibleCollapsedAnchor(collapsedBranch)
    }
  }

  // `hidden="until-found"` (`content-visibility: hidden`) can still report non-zero rects inside
  // Chromium, so always walk out of hidden subtrees to the nearest visible collapsed ancestor row.
  while (anchor !== scroller) {
    const hiddenAncestor = anchor.closest<HTMLElement>(
      '[hidden], [data-thread-until-found="hidden"]'
    )
    if (!hiddenAncestor || !scroller.contains(hiddenAncestor)) {
      break
    }
    const parentNode = hiddenAncestor.parentElement?.closest<HTMLElement>(
      '[data-thread-node-id], [data-thread-root]'
    )
    const nextAnchor =
      parentNode && scroller.contains(parentNode)
        ? visibleCollapsedAnchor(parentNode)
        : scroller.querySelector<HTMLElement>(`[data-thread-root="${CSS.escape(rootId)}"]`)
    if (!nextAnchor || nextAnchor === anchor) {
      break
    }
    anchor = nextAnchor
  }

  return anchor
}

export function offViewportDirection(
  scroller: HTMLElement | null,
  nodeId: string,
  rootId: string,
  options?: {
    collapsedIds?: ReadonlySet<string>
    ancestorIds?: readonly string[]
  }
): 'up' | 'down' | null {
  if (!scroller) {
    return null
  }
  const scrollerRect = scroller.getBoundingClientRect()
  if (scrollerRect.height <= 0) {
    return null
  }
  const escapedRoot = CSS.escape(rootId)
  const targetEl =
    findThreadNodeElement(scroller, nodeId) ??
    scroller.querySelector<HTMLElement>(`[data-thread-root="${escapedRoot}"]`)
  if (!targetEl) {
    return null
  }
  const collapsedIds = options?.collapsedIds
  const outermostCollapsedId =
    collapsedIds && collapsedIds.size > 0
      ? (options.ancestorIds?.find((id) => collapsedIds.has(id)) ??
        (collapsedIds.has(nodeId) ? nodeId : undefined))
      : undefined
  const anchorEl = resolveVisibleViewportAnchor(scroller, targetEl, rootId, outermostCollapsedId)
  const rect = anchorEl.getBoundingClientRect()
  const effectiveRect =
    rect.height === 0 && rect.width === 0
      ? (scroller
          .querySelector<HTMLElement>(`[data-thread-root="${escapedRoot}"]`)
          ?.getBoundingClientRect() ?? rect)
      : rect
  if (effectiveRect.bottom < scrollerRect.top + 24) {
    return 'up'
  }
  if (effectiveRect.top > scrollerRect.bottom - 24) {
    return 'down'
  }
  return null
}

export type ReparentedMessageEntry = {
  nodeId: string
  rootId: string
  topicPreview: string
  authorName: string
}

export function findReparentedMessages(
  prevPlacements: ReadonlyMap<string, MessagePlacement>,
  nextPlacements: ReadonlyMap<string, MessagePlacement>
): ReparentedMessageEntry[] {
  const reparented: ReparentedMessageEntry[] = []
  for (const [messageId, next] of nextPlacements) {
    const previous = prevPlacements.get(messageId)
    if (
      previous &&
      !previous.underMissingParent &&
      next.parentId !== null &&
      (previous.rootId !== next.rootId || previous.parentId !== next.parentId)
    ) {
      reparented.push({
        nodeId: messageId,
        rootId: next.rootId,
        topicPreview: next.topicPreview,
        authorName: next.authorName
      })
    }
  }
  return reparented
}

export function filterOffViewportEntries<T extends { nodeId: string; rootId: string }>(
  entries: readonly T[],
  scroller: HTMLElement | null,
  forest: readonly BotGroupThreadRoot[],
  collapsedIds: ReadonlySet<string>
): { entry: T; direction: 'up' | 'down' }[] {
  const result: { entry: T; direction: 'up' | 'down' }[] = []
  for (const entry of entries) {
    const direction = offViewportDirection(scroller, entry.nodeId, entry.rootId, {
      collapsedIds,
      ancestorIds: findBotGroupThreadAncestorIds(forest, entry.nodeId)
    })
    if (direction) {
      result.push({ entry, direction })
    }
  }
  return result
}

/**
 * Scrolls `element` into view and resolves once the scroll finishes.
 * Uses native scroll method promises when available, falling back to `scrollend` + idle timer.
 */
export function scrollIntoViewAsync(
  element: HTMLElement,
  options: ScrollIntoViewOptions,
  scroller: HTMLElement
): Promise<void> {
  const result: unknown = element.scrollIntoView(options)
  if (result instanceof Promise) {
    return result.then(() => undefined)
  }
  if (options.behavior !== 'smooth' || scroller.scrollHeight <= scroller.clientHeight) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    let timeoutId: ReturnType<typeof setTimeout>
    const finish = (): void => {
      clearTimeout(timeoutId)
      scroller.removeEventListener('scrollend', finish)
      scroller.removeEventListener('scroll', onScroll)
      resolve()
    }
    const onScroll = (): void => {
      clearTimeout(timeoutId)
      timeoutId = setTimeout(finish, 100)
    }
    scroller.addEventListener('scrollend', finish, { once: true })
    scroller.addEventListener('scroll', onScroll, { passive: true })
    timeoutId = setTimeout(finish, 100)
  })
}
