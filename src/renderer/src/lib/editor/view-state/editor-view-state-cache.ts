import type { editor, ISelection } from 'monaco-editor'
import type { PanZoomSize, PanZoomView } from '#shared/document-preview/pan-zoom-view'

// Pinned views do not count against the unpinned entry limit.
const CACHE_MAX_ENTRIES = 64

type MapPinState = {
  ownersByKey: Map<unknown, Set<string>>
  unpinnedKeys: Set<unknown>
  maxEntries: number
  map: Map<unknown, unknown>
}

type PinnedCacheEntry = {
  state: MapPinState
  key: unknown
}

const mapPinStateByMap = new WeakMap<object, MapPinState>()
const pinnedEntriesByOwner = new Map<string, PinnedCacheEntry[]>()
export type EditorTabViewStateOwner = { fileId: string; tabId: string }
export type EditorViewStateOwner = string | EditorTabViewStateOwner
type OwnerResolver = (owner: EditorViewStateOwner) => string | undefined
const liveOwnerResolvers = new Set<OwnerResolver>()

export function registerEditorViewStateOwnerResolver(resolve: OwnerResolver): () => void {
  liveOwnerResolvers.add(resolve)
  return () => {
    liveOwnerResolvers.delete(resolve)
  }
}

function liveOwnerKey(owner: EditorViewStateOwner): string | undefined {
  if (liveOwnerResolvers.size === 0 && typeof owner === 'string') {
    return owner
  }
  for (const resolve of liveOwnerResolvers) {
    const key = resolve(owner)
    if (key !== undefined) {
      return key
    }
  }
  return undefined
}

function evictOverflowUnpinned(state: MapPinState): void {
  while (state.unpinnedKeys.size > state.maxEntries) {
    const oldest = state.unpinnedKeys.values().next().value
    state.unpinnedKeys.delete(oldest)
    state.map.delete(oldest)
  }
}

function pinCacheKey(state: MapPinState, key: unknown, ownerId: string): void {
  let owners = state.ownersByKey.get(key)
  if (!owners) {
    owners = new Set()
    state.ownersByKey.set(key, owners)
  }
  if (!owners.has(ownerId)) {
    owners.add(ownerId)
    state.unpinnedKeys.delete(key)
    let entries = pinnedEntriesByOwner.get(ownerId)
    if (!entries) {
      entries = []
      pinnedEntriesByOwner.set(ownerId, entries)
    }
    entries.push({ state, key })
  }
}

/** Release open-view pins in O(1) amortized time per entry so bulk tab close scales linearly. */
export function unpinEditorViewStateOwner(ownerId: string): void {
  const entries = pinnedEntriesByOwner.get(ownerId)
  if (!entries) {
    return
  }
  pinnedEntriesByOwner.delete(ownerId)
  for (const { state, key } of entries) {
    const owners = state.ownersByKey.get(key)
    if (!owners) {
      continue
    }
    owners.delete(ownerId)
    if (owners.size === 0) {
      state.ownersByKey.delete(key)
      if (state.map.has(key)) {
        state.unpinnedKeys.add(key)
        evictOverflowUnpinned(state)
      }
    }
  }
}

/** Bound module-scoped maps with insertion-order LRU while keeping still-open views pinned until close. */
export function setWithLRU<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxEntries: number = CACHE_MAX_ENTRIES,
  owner?: EditorViewStateOwner
): void {
  map.delete(key)
  map.set(key, value)
  const pin = owner && liveOwnerKey(owner)
  const limit = Math.max(0, maxEntries)
  let state = mapPinStateByMap.get(map)
  if (!state) {
    // Caches that never pin already have their full LRU order in the map.
    if (!pin) {
      while (map.size > limit) {
        const oldest = map.keys().next()
        if (oldest.done) {
          break
        }
        map.delete(oldest.value)
      }
      return
    }
    state = { map, ownersByKey: new Map(), unpinnedKeys: new Set(map.keys()), maxEntries: limit }
    mapPinStateByMap.set(map, state)
  }
  state.maxEntries = limit
  if (pin) {
    pinCacheKey(state, key, pin)
  } else if (!state.ownersByKey.has(key)) {
    state.unpinnedKeys.delete(key)
    state.unpinnedKeys.add(key)
  }
  evictOverflowUnpinned(state)
}

// Caches that pin views have a separate eviction order even when callers delete entries directly.
export class EditorViewStateCache<V> extends Map<string, V> {
  override delete(key: string): boolean {
    mapPinStateByMap.get(this)?.unpinnedKeys.delete(key)
    return super.delete(key)
  }

  override clear(): void {
    mapPinStateByMap.get(this)?.unpinnedKeys.clear()
    super.clear()
  }
}

// Module maps preserve positions across remount without broadcasting store updates on every scroll.
export const scrollTopCache = new EditorViewStateCache<number>()

// Keep cursor/selection changes outside Zustand for the same no-rerender reason.
export const editorSelectionCache = new EditorViewStateCache<readonly ISelection[]>()

// ProseMirror document offsets, which Monaco's line-and-column selections cannot hold.
export type RichMarkdownSelection = { anchor: number; head: number; text: string }
export const richMarkdownSelectionCache = new EditorViewStateCache<RichMarkdownSelection>()

// <details> blocks the reader toggled, kept across Markdown preview remounts.
export const markdownPreviewDetailsOpenCache = new EditorViewStateCache<boolean>()

// Collapsed Markdown outline headings, kept across panel remounts.
export const markdownTocCollapsedIdsCache = new EditorViewStateCache<ReadonlySet<string>>()

// Store pdf.js user-space locations; pixel offsets drift when pane width/zoom rebuilds page layout.
export type PdfViewPosition = { pageNumber: number; top: number; left: number }
export const pdfViewPositionCache = new EditorViewStateCache<PdfViewPosition>()

// Persist per-clip position and speed across media-tab unmounts so return does not restart the clip.
export const mediaPlaybackStateCache = new EditorViewStateCache<{
  currentTime: number
  playbackRate: number
}>()

// One volume/mute choice shared by every media preview so new previews open at the user's last level.
export const mediaVolumePreference = { volume: 1, muted: false }

// Monaco diff view state includes both cursors/selections and model state; preserve that context beyond numeric scrolling, as VS Code does.
export const diffViewStateCache = new EditorViewStateCache<editor.IDiffEditorViewState>()

// Full Monaco view state carries folds and horizontal scroll that scrollTop/selection caches miss.
export const editorViewStateCache = new EditorViewStateCache<editor.ICodeEditorViewState>()

export function modelViewStateKey(viewStateKey: string, modelUri: string): string {
  return JSON.stringify([viewStateKey, modelUri])
}

/** Moves the saved view states of background tabs along when their model's text changes. */
export function updateEditorViewStatesOfModel(
  modelUri: string,
  update: (viewState: editor.ICodeEditorViewState) => editor.ICodeEditorViewState
): void {
  const keyEnd = `,${JSON.stringify(modelUri)}]`
  for (const [key, viewState] of editorViewStateCache) {
    if (key.endsWith(keyEnd)) {
      editorViewStateCache.set(key, update(viewState))
    }
  }
}

// Preserve per-pane image pan/zoom transforms across parking remounts until the tab closes.
type ImagePanZoomSnapshot = { content: PanZoomSize; view: PanZoomView }
export const imagePanZoomCache = new EditorViewStateCache<ImagePanZoomSnapshot>()

// A plugin custom editor's own view (scroll, zoom) as JSON text, handed back when its frame remounts.
export const pluginEditorViewStateCache = new EditorViewStateCache<string>()
