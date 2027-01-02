import { revealMarkdownNavigationDetails } from '../../markdown/navigation/markdown-navigation-details'
import { listenMarkdownPreviewScrollInput } from '../viewport/markdown-preview-scroll-input'

const UNCHANGED_FRAMES_WHEN_OPEN = 2
// Survives a cancelled reveal, so the next one still waits for the same section.
const openingSections = new WeakSet<HTMLDetailsElement>()

function openSectionsAround(match: Range): HTMLDetailsElement | undefined {
  const parent = match.startContainer.parentElement
  const sections: HTMLDetailsElement[] = []
  for (let section = parent?.closest('details'); section;) {
    sections.push(section)
    section = section.parentElement?.closest('details')
  }
  const closed = sections.filter((section) => !section.open)
  if (parent && closed.length > 0) {
    // Direct body text has no wrapper, and navigation starts at the target's parent.
    if (parent instanceof HTMLDetailsElement) {
      parent.open = true
    }
    revealMarkdownNavigationDetails(parent)
  }
  for (const section of closed) {
    if (section.open) {
      openingSections.add(section)
    }
  }
  return sections.findLast((section) => openingSections.has(section))
}

/** Opens the sections around a match and scrolls once they are fully open; returns a cancel. */
export function revealMatchInsideDetails(
  container: HTMLDivElement,
  match: Range,
  scrollToMatch: () => void
): (() => void) | undefined {
  const section = openSectionsAround(match)
  if (!section) {
    scrollToMatch()
    return undefined
  }
  let height: number | undefined
  let unchangedFrames = 0
  // Chromium reports neither events nor animations for ::details-content, so watch the height.
  const scrollOnceOpen = (): void => {
    const nextHeight = section.getBoundingClientRect().height
    unchangedFrames = nextHeight === height ? unchangedFrames + 1 : 0
    height = nextHeight
    if (unchangedFrames < UNCHANGED_FRAMES_WHEN_OPEN) {
      frame = requestAnimationFrame(scrollOnceOpen)
      return
    }
    openingSections.delete(section)
    stopInput()
    scrollToMatch()
  }
  let frame = requestAnimationFrame(scrollOnceOpen)
  const cancel = (): void => {
    cancelAnimationFrame(frame)
    stopInput()
  }
  const stopInput = listenMarkdownPreviewScrollInput(container, cancel)
  return cancel
}
