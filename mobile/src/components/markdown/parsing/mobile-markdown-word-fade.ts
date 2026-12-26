import type { Nodes, Root, RootContent } from 'mdast'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { useWordFadeAllowed, WORD_FADE_MS } from './mobile-markdown-fade-in'
import { mobileMarkdownSettledCount } from './mobile-markdown-growing-tree'

/** The text drawn in the last fade window, in counted characters of the whole drawing. */
export type MobileMarkdownWordFade = {
  /** Where each text or inline code node reaching into the window starts. */
  starts: ReadonlyMap<Nodes, number>
  /** Where each step's new text starts, oldest first; the first is where the window starts. */
  steps: readonly number[]
}

/** Words keep their spans a little past their fade, so none is redrawn plain mid-fade. */
const FADE_WINDOW_MS = WORD_FADE_MS + 40

type Sample = { at: number; length: number }

type SettledPrefixTotal = {
  count: number
  lastBlock: RootContent
  length: number
}

type FadeState = {
  samples: Sample[] | null
  prefix: SettledPrefixTotal | null
}

/** The characters the fade counts, in reading order: text and inline code, links' labels included. */
function fadedLength(node: Nodes): number {
  if (node.type === 'text' || node.type === 'inlineCode') {
    return node.value.length
  }
  let length = 0
  if ('children' in node) {
    for (const child of node.children) {
      length += fadedLength(child)
    }
  }
  return length
}

/** Total counted characters in `root`, advancing from the prior settled prefix without re-walking
 *  earlier blocks when `root` continues the same append-only parse. */
function rootFadedLength(
  root: Root,
  cachedPrefix: SettledPrefixTotal | null
): { length: number; prefix: SettledPrefixTotal | null } {
  const settledCount = mobileMarkdownSettledCount(root)
  let start = 0
  let length = 0
  let prefix: SettledPrefixTotal | null = null
  if (settledCount > 0) {
    // A settled node comes from one parse on one fixed prefix, so `lastBlock` identity implies the whole prefix matches.
    const canReuse =
      cachedPrefix !== null &&
      cachedPrefix.count <= settledCount &&
      root.children[cachedPrefix.count - 1] === cachedPrefix.lastBlock
    if (canReuse && cachedPrefix.count === settledCount) {
      length = cachedPrefix.length
      prefix = cachedPrefix
    } else {
      if (canReuse) {
        start = cachedPrefix.count
        length = cachedPrefix.length
      }
      for (let index = start; index < settledCount; index += 1) {
        length += fadedLength(root.children[index]!)
      }
      prefix = {
        count: settledCount,
        lastBlock: root.children[settledCount - 1]!,
        length
      }
    }
    start = settledCount
  }
  for (let index = start; index < root.children.length; index += 1) {
    length += fadedLength(root.children[index]!)
  }
  return { length, prefix }
}

/** Records where each node ending after `from` starts, walking back from `end`; returns where
 *  `node` starts, or a point at or before `from` once the walk is past it. */
function markFading(node: Nodes, end: number, from: number, starts: Map<Nodes, number>): number {
  if (node.type === 'text' || node.type === 'inlineCode') {
    const start = end - node.value.length
    starts.set(node, start)
    return start
  }
  if (!('children' in node)) {
    return end
  }
  const children: readonly Nodes[] = node.children
  for (let index = children.length - 1; index >= 0 && end > from; index -= 1) {
    end = markFading(children[index]!, end, from, starts)
  }
  return end
}

/** Whether `node`'s first words are in the fade window, so what draws with them fades too. */
export function mobileMarkdownStartsInFade(
  node: Nodes,
  fade: MobileMarkdownWordFade | undefined
): boolean {
  let first: Nodes | undefined = node
  while (first && first.type !== 'text' && first.type !== 'inlineCode') {
    first = 'children' in first ? first.children[0] : undefined
  }
  const start = first && fade?.starts.get(first)
  return start !== undefined && start >= fade!.steps[0]!
}

/** The words drawn in the last fade window, while text grows on the page. New text lands at the
 *  end, so they are the drawing's last characters. Text there on the first growing draw (a reply
 *  mounted mid-stream) and text drawn settled (history) never fade; nor does anything under
 *  Reduce Motion or on native. */
export function useMobileMarkdownWordFade(
  root: Root,
  growing: boolean,
  enabled: boolean
): MobileMarkdownWordFade | undefined {
  const on = useWordFadeAllowed() && enabled
  // The drawn length at each commit, back to the last one before the window as of the last commit,
  // so a word keeps its span for the window and at most one step more.
  const state = useRef<FadeState>({ samples: null, prefix: null })
  const fade = useMemo(() => {
    // Once text has grown, the settled draw keeps its last words' spans, so none pops mid-fade.
    // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
    const { samples: history, prefix: cachedPrefix } = state.current
    if (!on || (!growing && history === null)) {
      return { length: undefined, fading: undefined, prefix: null }
    }
    const { length, prefix } = rootFadedLength(root, cachedPrefix)
    // Each commit's text fades as one span: its words mount together, so they would fade as one.
    const steps: number[] = []
    for (const sample of history ?? [{ length }]) {
      if (steps.length === 0 || sample.length > steps.at(-1)!) {
        steps.push(sample.length)
      }
    }
    if (length <= steps[0]!) {
      return { length, fading: undefined, prefix }
    }
    const starts = new Map<Nodes, number>()
    markFading(root, length, steps[0]!, starts)
    return { length, fading: { starts, steps }, prefix }
  }, [root, growing, on])
  useLayoutEffect(() => {
    state.current.prefix = fade.prefix
    if (fade.length === undefined) {
      // Reduce Motion came on: the next draw with it off starts over, so drawn words stay put.
      state.current.samples = null
      return
    }
    const now = performance.now()
    const history = state.current.samples
    if (history === null) {
      state.current.samples = [{ at: -Infinity, length: fade.length }]
      return
    }
    // A closing marker (`**`) stops counting as text: what follows the shorter drawing is new.
    for (const sample of history) {
      sample.length = Math.min(sample.length, fade.length)
    }
    history.push({ at: now, length: fade.length })
    while (history.length > 1 && history[1]!.at <= now - FADE_WINDOW_MS) {
      history.shift()
    }
  }, [fade])
  return fade.fading
}
