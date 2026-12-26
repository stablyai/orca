// One MessageProcessor per session: surfaces live longer than the message that created them, so a
// later turn's updateComponents lands on the surface an earlier message's host renders.
import { renderMarkdown } from '@a2ui/markdown-it'
import {
  MessageProcessor,
  basicCatalog,
  injectBasicCatalogStyles,
  setMarkdownRenderer,
  type ActionPayload
} from '@a2ui/web_core/v1_0'
import type { ReactCatalogComponent } from '@a2ui/react'

// react types its catalog entries against zod 4 (the root's), web_core's catalog against zod 3; the
// any bridge is that seam, not a loosening of either.
// oxlint-disable-next-line typescript/no-explicit-any -- zod 3 (web_core) meets zod 4 (react's peer, resolved to root).
type LooseCatalogComponent = ReactCatalogComponent<any>

const processors = new Map<string, MessageProcessor<LooseCatalogComponent>>()
// A re-fed createSurface for a live surfaceId fails as one error envelope, so remounts and replays feed once.
const fedSources = new Set<string>()
// The processor's handler delegates here, so the sender a render installed last is the one an action reaches.
const actionSenders = new Map<string, (payload: ActionPayload) => void>()
let basicsInitialized = false

/** The catalog's styles and its markdown renderer are page-wide; the first processor pays for them. */
function initA2uiBasics(): void {
  if (basicsInitialized) {
    return
  }
  basicsInitialized = true
  injectBasicCatalogStyles()
  setMarkdownRenderer(renderMarkdown)
}

export function getA2uiProcessor(sessionId: string): MessageProcessor<LooseCatalogComponent> {
  const existing = processors.get(sessionId)
  if (existing) {
    return existing
  }
  initA2uiBasics()
  const processor = new MessageProcessor<LooseCatalogComponent>([basicCatalog], (payload) =>
    actionSenders.get(sessionId)?.(payload)
  )
  processors.set(sessionId, processor)
  return processor
}

export function setA2uiActionSender(
  sessionId: string,
  sender: (payload: ActionPayload) => void
): void {
  actionSenders.set(sessionId, sender)
}

/** True the first time a key is claimed; the release clears the session's keys so a remount re-feeds. */
export function claimFedSource(key: string): boolean {
  if (fedSources.has(key)) {
    return false
  }
  fedSources.add(key)
  return true
}

export function releaseA2uiSession(sessionId: string): void {
  processors.get(sessionId)?.dispose()
  processors.delete(sessionId)
  actionSenders.delete(sessionId)
  for (const key of fedSources) {
    if (key.startsWith(`${sessionId}|`)) {
      fedSources.delete(key)
    }
  }
}
