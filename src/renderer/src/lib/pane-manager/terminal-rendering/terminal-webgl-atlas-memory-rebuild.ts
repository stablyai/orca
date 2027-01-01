import type { ManagedPaneInternal } from '../pane-manager-types'
import type { ForegroundTerminalOutputTarget } from '../terminal-output/pane-terminal-foreground-render-settle'
import { recordTerminalWebglDiagnostic } from '#shared/terminal/diagnostics/terminal-webgl-diagnostics'
import { isElementInVisiblePaneManager } from '../pane-manager-registry'
import { getWindowParkVisible } from '../../window-activity/window-park-visibility'
import {
  isTerminalWebglAtlasRebuildParked,
  rebuildingTerminalWebglAtlasParkWatch,
  terminalWebglAtlasInteractionEndsAt,
  whenTerminalWebglAtlasRebuildUnparked
} from './terminal-webgl-atlas-rebuild-interaction'
import { paneIsCoveredByNativeChat } from '@/lib/pane-manager/pane-focus/native-chat-covered-pane'

// A 4096² merged page reaches ~64 MiB, and on 16-slot Apple GPUs sub-4096² pages (e.g. 3×2048² + 3×1024² + 10×512²) can sit at ~70 MiB/context without ever merging to 4096²; each context keeps its upload memory until destroyed.
const ATLAS_REBUILD_PAGE_SIZE = 4096
const ATLAS_REBUILD_BYTES_THRESHOLD = 32 * 1024 * 1024
const ATLAS_REBUILD_MIN_INTERVAL_MS = 60_000
// A rebuild recreates its atlas's contexts one per frame, so it waits for output into that atlas to pause and for user input to stop; output that never pauses keeps the memory, as before this change.
const ATLAS_REBUILD_QUIET_MS = 2_000
// A quiet atlas blocked by an on-screen synchronized-output frame looks again this soon; xterm's watchdog closes a frame within a second.
const ATLAS_REBUILD_FRAME_RETRY_MS = 250
const ATLAS_REBUILD_MAX_FRAME_RETRIES = 8
// Only macOS was measured retaining it (desktop app and Mac browsers); elsewhere a mass context recreate risks the driver's context budget. Touch excludes iPadOS desktop-mode agents.
const ATLAS_MEMORY_REBUILD_ENABLED =
  typeof navigator !== 'undefined' &&
  navigator.userAgent.includes('Macintosh') &&
  !(navigator.maxTouchPoints > 0)

// xterm's shared TextureAtlas, read from the addon's private renderer: its identity, page canvases, and clearTexture to empty it in place.
type GlyphAtlas = {
  readonly pages: readonly unknown[]
  readonly _overflowSizePage?: unknown
  clearTexture?: () => void
}

function normalAtlasBytes(atlas: GlyphAtlas): number {
  let bytes = 0
  for (const entry of atlas.pages) {
    if (
      entry === atlas._overflowSizePage ||
      typeof entry !== 'object' ||
      entry === null ||
      !('canvas' in entry)
    ) {
      continue
    }
    const { canvas } = entry
    if (
      typeof canvas !== 'object' ||
      canvas === null ||
      !('width' in canvas) ||
      !('height' in canvas)
    ) {
      continue
    }
    const { width, height } = canvas
    if (
      typeof width === 'number' &&
      typeof height === 'number' &&
      width > 0 &&
      height > 0 &&
      width <= ATLAS_REBUILD_PAGE_SIZE &&
      height <= ATLAS_REBUILD_PAGE_SIZE
    ) {
      bytes += width * height * 4
    }
  }
  return bytes
}
type PaneFilter = (pane: ManagedPaneInternal) => boolean
/** Rechecked on each pane's own frame: 'skip' leaves it detached until reveal, 'wait' holds it a frame. */
export type DeferredReattachVerdict = 'now' | 'wait' | 'skip'
type AtlasRebuilder = (
  panes: ManagedPaneInternal[],
  shouldReattach: PaneFilter,
  verdictOnItsFrame: (pane: ManagedPaneInternal) => DeferredReattachVerdict
) => void

let rebuildPanes: AtlasRebuilder | null = null
let rebuildTimer: ReturnType<typeof setTimeout> | null = null
// Successful or deferred, attempts stay an interval apart so per-chunk output can't drive repeated scans.
let lastAttemptAt = Number.NEGATIVE_INFINITY
// Per atlas, so one atlas's output never re-arms another; weak so a retired atlas is never kept alive.
const atlasesWithLargePage = new WeakSet<GlyphAtlas>()
const atlasesWithOutput = new WeakSet<GlyphAtlas>()
const lastOutputAt = new WeakMap<GlyphAtlas, number>()
const frameRetryAt = new WeakMap<GlyphAtlas, number>()
const frameRetries = new WeakMap<GlyphAtlas, number>()
const attachedPanes = new Map<unknown, ManagedPaneInternal>()
// Owners indexed per atlas, so an attempt visits only the due atlases' panes, never every terminal.
const atlasOwners = new WeakMap<GlyphAtlas, Set<ManagedPaneInternal>>()
const paneAtlases = new WeakMap<ManagedPaneInternal, GlyphAtlas>()
// Strong only until rebuilt or ownerless.
const dueAtlases = new Set<GlyphAtlas>()
// Chat-covered panes a rebuild left detached; the cover's unmount gives them WebGL back.
const coveredDetachedPanes = new WeakMap<ManagedPaneInternal['terminal'], ManagedPaneInternal>()

function atlasOf(pane: ManagedPaneInternal): GlyphAtlas | undefined {
  const addon = pane.webglAddon
  if (!addon || !('_renderer' in addon)) {
    return undefined
  }
  const renderer = addon._renderer
  if (typeof renderer !== 'object' || renderer === null || !('_charAtlas' in renderer)) {
    return undefined
  }
  return isGlyphAtlas(renderer._charAtlas) ? renderer._charAtlas : undefined
}

function isGlyphAtlas(value: unknown): value is GlyphAtlas {
  return (
    typeof value === 'object' && value !== null && 'pages' in value && Array.isArray(value.pages)
  )
}

function forgetOwner(pane: ManagedPaneInternal): void {
  const previous = paneAtlases.get(pane)
  if (!previous) {
    return
  }
  paneAtlases.delete(pane)
  const owners = atlasOwners.get(previous)
  owners?.delete(pane)
  if (!owners?.size) {
    forgetDue(previous)
  }
}

/** Files the pane under its current atlas; xterm swaps atlases on font or theme changes. */
function indexOwner(pane: ManagedPaneInternal): GlyphAtlas | undefined {
  const atlas = atlasOf(pane)
  if (paneAtlases.get(pane) === atlas) {
    return atlas
  }
  forgetOwner(pane)
  if (!atlas) {
    return undefined
  }
  paneAtlases.set(pane, atlas)
  const owners = atlasOwners.get(atlas)
  if (owners) {
    owners.add(pane)
  } else {
    atlasOwners.set(atlas, new Set([pane]))
  }
  return atlas
}

function markIfDue(atlas: GlyphAtlas): void {
  if (atlasesWithLargePage.has(atlas) && atlasesWithOutput.has(atlas)) {
    dueAtlases.add(atlas)
    scheduleRebuild()
  }
}

/** When the atlas may rebuild: its output paused and user input stopped. */
function readyAt(atlas: GlyphAtlas): number {
  const quiet = (lastOutputAt.get(atlas) ?? Number.NEGATIVE_INFINITY) + ATLAS_REBUILD_QUIET_MS
  const frameRetry = frameRetryAt.get(atlas) ?? Number.NEGATIVE_INFINITY
  return Math.max(terminalWebglAtlasInteractionEndsAt(), quiet, frameRetry)
}

function forgetDue(atlas: GlyphAtlas): void {
  dueAtlases.delete(atlas)
  frameRetryAt.delete(atlas)
  frameRetries.delete(atlas)
}

/** Wired by the reattach module, which owns detaching and reattaching pane renderers. */
export function setTerminalWebglAtlasRebuilder(rebuilder: AtlasRebuilder): void {
  rebuildPanes = rebuilder
}

/** Shown: window shown, tab shown, and the pane laid out (not an expanded split's hidden sibling). */
function shownPaneFilter(): PaneFilter {
  if (!getWindowParkVisible()) {
    return () => false
  }
  return (pane) =>
    isElementInVisiblePaneManager(pane.container) && pane.container.getClientRects().length > 0
}

/** A pane hidden, covered or mid synchronized-output frame since the rebuild must not get its context yet. */
function deferredReattachVerdict(pane: ManagedPaneInternal): DeferredReattachVerdict {
  if (!shownPaneFilter()(pane)) {
    return 'skip'
  }
  if (paneIsCoveredByNativeChat(pane)) {
    coveredDetachedPanes.set(pane.terminal, pane)
    return 'skip'
  }
  return pane.terminal.modes.synchronizedOutputMode ? 'wait' : 'now'
}

function rebuildDueAtlases(): void {
  rebuildTimer = null
  if (dueAtlases.size === 0) {
    return
  }
  if (isTerminalWebglAtlasRebuildParked()) {
    // Hidden or unfocused: sleep until the window is shown and focused, instead of dropping contexts or polling on output.
    whenTerminalWebglAtlasRebuildUnparked(scheduleRebuild)
    return
  }
  const now = performance.now()
  const ready = [...dueAtlases].filter((atlas) => readyAt(atlas) <= now)
  if (ready.length === 0) {
    scheduleRebuild()
    return
  }
  const shown = shownPaneFilter()
  const onScreen: PaneFilter = (pane) => shown(pane) && !paneIsCoveredByNativeChat(pane)
  const panes: ManagedPaneInternal[] = []
  let retry = false
  let attempted = false
  for (const atlas of ready) {
    const atlasPanes = [...(atlasOwners.get(atlas) ?? [])].filter(
      (pane) => attachedPanes.get(pane.terminal) === pane && atlasOf(pane) === atlas
    )
    // A new canvas paints straight from the buffer, so an on-screen pane mid synchronized-output (DEC 2026) frame would show it half drawn; that atlas waits for the frame to close.
    if (atlasPanes.some((pane) => onScreen(pane) && pane.terminal.modes.synchronizedOutputMode)) {
      retry = true
      const retries = frameRetries.get(atlas) ?? 0
      if (retries < ATLAS_REBUILD_MAX_FRAME_RETRIES) {
        frameRetries.set(atlas, retries + 1)
        frameRetryAt.set(atlas, now + ATLAS_REBUILD_FRAME_RETRY_MS)
      } else {
        // A frame held open past xterm's watchdog: give up until output into this atlas (such as the frame closing) re-arms it, so a stuck frame never keeps an idle renderer waking.
        forgetDue(atlas)
        atlasesWithOutput.delete(atlas)
        attempted = true
      }
      continue
    }
    attempted = true
    // Emptied in place, so every recreated context joins a small atlas; destroying each old context frees what it retained. It rebuilds again only after a new large page and new output.
    atlas.clearTexture?.()
    forgetDue(atlas)
    atlasesWithLargePage.delete(atlas)
    atlasesWithOutput.delete(atlas)
    panes.push(...atlasPanes)
  }
  if (attempted) {
    lastAttemptAt = now
  }
  if (retry || dueAtlases.size > 0) {
    scheduleRebuild()
  }
  if (panes.length === 0) {
    return
  }
  // Decided before any detach: detaching changes layout, and reading rects afterwards forces one layout per pane.
  const reattach = new Set<ManagedPaneInternal>()
  for (const pane of panes) {
    if (!shown(pane)) {
      continue
    }
    if (paneIsCoveredByNativeChat(pane)) {
      coveredDetachedPanes.set(pane.terminal, pane)
    } else {
      reattach.add(pane)
    }
  }
  // Every owner of a due atlas detaches before any reattaches, or a remaining owner keeps it alive; only on-screen owners reattach now.
  const startedAt = performance.now()
  rebuildPanes?.(panes, (pane) => reattach.has(pane), deferredReattachVerdict)
  recordTerminalWebglDiagnostic('webgl-renderer-rebuild', {
    panes: panes.length,
    reattached: reattach.size,
    reason: 'atlas-memory',
    durationMs: Math.round(performance.now() - startedAt)
  })
}

function scheduleRebuild(): void {
  if (rebuildTimer !== null) {
    return
  }
  // Parked (by this scheduler or the queue): output must not restart the timer; the window coming back does.
  if (rebuildingTerminalWebglAtlasParkWatch()) {
    whenTerminalWebglAtlasRebuildUnparked(scheduleRebuild)
    return
  }
  // One timer, set to the earliest due atlas; output arriving later just moves that atlas's time, checked when the timer fires.
  let at = Number.POSITIVE_INFINITY
  for (const atlas of dueAtlases) {
    at = Math.min(at, readyAt(atlas))
  }
  // Also leaves xterm's atlas callback first; the rebuild disposes renderers mid-render.
  const delay = Math.max(
    0,
    lastAttemptAt + ATLAS_REBUILD_MIN_INTERVAL_MS - performance.now(),
    at - performance.now()
  )
  rebuildTimer = setTimeout(rebuildDueAtlases, delay)
}

/** Tracks an attached WebGL pane for the renderer's lifetime. */
export function trackTerminalWebglAtlasPane(pane: ManagedPaneInternal): void {
  coveredDetachedPanes.delete(pane.terminal)
  if (ATLAS_MEMORY_REBUILD_ENABLED) {
    attachedPanes.set(pane.terminal, pane)
    indexOwner(pane)
  }
}

/** The pane a rebuild left detached under this chat cover, if it is still shown and should get WebGL back now. */
export function takeCoveredDetachedPane(
  terminal: ManagedPaneInternal['terminal']
): ManagedPaneInternal | undefined {
  const pane = coveredDetachedPanes.get(terminal)
  coveredDetachedPanes.delete(terminal)
  return pane && shownPaneFilter()(pane) ? pane : undefined
}

/** Forgets a detached pane so a closed pane is not kept alive. */
export function untrackTerminalWebglAtlasPane(pane: ManagedPaneInternal): void {
  attachedPanes.delete(pane.terminal)
  forgetOwner(pane)
}

/** Re-files a pane whose renderer swapped atlases (font, zoom or theme change), so a rebuild reaches every owner. */
export function noteTerminalWebglAtlasChange(pane: ManagedPaneInternal): void {
  // xterm fires this before it assigns the new atlas.
  queueMicrotask(() => {
    if (attachedPanes.get(pane.terminal) === pane) {
      indexOwner(pane)
    }
  })
}

/** Marks PTY output for the pane's atlas; repaints, warm-up, reveals and empty parse barriers never come through here. */
export function noteTerminalWebglAtlasOutput(terminal: ForegroundTerminalOutputTarget): void {
  const pane = attachedPanes.get(terminal)
  const atlas = pane ? indexOwner(pane) : undefined
  if (!atlas) {
    return
  }
  atlasesWithOutput.add(atlas)
  lastOutputAt.set(atlas, performance.now())
  markIfDue(atlas)
}

/** Requests a rebuild of the grown atlas's renderers, at most every 60 s, only after PTY output into that atlas, once it and user input pause. */
export function handleTerminalWebglAtlasPage(
  page: { width: number },
  pane: ManagedPaneInternal
): void {
  if (!ATLAS_MEMORY_REBUILD_ENABLED || attachedPanes.get(pane.terminal) !== pane) {
    return
  }
  // xterm forwards every page event to each renderer sharing the atlas, so this also completes the owner index.
  const atlas = indexOwner(pane)
  // Ignore oversized-glyph overflow pages (>4096): they come back as soon as the glyph redraws, so a rebuild can't free them.
  if (
    !atlas ||
    page.width > ATLAS_REBUILD_PAGE_SIZE ||
    (page.width !== ATLAS_REBUILD_PAGE_SIZE &&
      normalAtlasBytes(atlas) < ATLAS_REBUILD_BYTES_THRESHOLD)
  ) {
    return
  }
  atlasesWithLargePage.add(atlas)
  markIfDue(atlas)
}
