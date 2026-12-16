import { app, ipcMain, type WebContents } from 'electron'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GridViewScreen } from '../../shared/keybindings/grid-view-shortcuts'
import { isFullTrustUIRenderer } from './ui'

// The desktop grid view's saved layout, one per Orca profile. A file of its own, outside profile state
// and UI state, so no runtime RPC, paired client, phone or settings sync ever reads it.
const GRID_VIEW_FILE = 'grid-view.json'
const MAX_BYTES = 64 * 1024

let profileDirectory: (() => string) | null = null

function gridViewPath(): string {
  return join(profileDirectory?.() ?? app.getPath('userData'), GRID_VIEW_FILE)
}

async function readBounded(path: string): Promise<string | null> {
  try {
    const raw = await readFile(path, 'utf8')
    return raw.length <= MAX_BYTES ? raw : null
  } catch {
    return null
  }
}

async function readGridViewState(): Promise<string | null> {
  // A reload can read while an earlier write is still renaming; read what that write left.
  await gridViewWritesSettled()
  return readBounded(gridViewPath())
}

async function writeGridViewState(raw: unknown): Promise<void> {
  const path = gridViewPath()
  if (raw === null) {
    await rm(path, { force: true })
    return
  }
  if (typeof raw !== 'string' || raw.length > MAX_BYTES) {
    throw new Error('grid view state is not a bounded string')
  }
  // Temp file + rename: a crash mid-write leaves the previous view, never half a file.
  const temp = `${path}.tmp`
  await writeFile(temp, raw, 'utf8')
  await rename(temp, path)
}

// Writes run one at a time in arrival order, each starting as soon as it arrives (no batching delay).
let writes: Promise<unknown> = Promise.resolve()

/** Settles once every write that has arrived is on disk; quit waits for it. */
export function gridViewWritesSettled(): Promise<void> {
  return writes.then(
    () => {},
    () => {}
  )
}

// What each window's grid shows, by renderer id, so shortcut routing can yield grid chords to it.
const screens = new Map<number, GridViewScreen>()

export function getGridViewScreen(renderer: WebContents | null | undefined): GridViewScreen {
  return (renderer && screens.get(renderer.id)) ?? 'none'
}

export function registerGridViewStateHandlers(store: {
  getProfileStorageDirectory(): string
}): void {
  profileDirectory = () => store.getProfileStorageDirectory()
  // Only Orca's own app windows read or write the grid (the renderer keeps it to the main one), never a page.
  ipcMain.handle('gridView:setScreen', (event, screen: unknown) => {
    if (!isFullTrustUIRenderer(event.sender)) {
      return
    }
    const { id } = event.sender
    if (!screens.has(id)) {
      event.sender.once('destroyed', () => screens.delete(id))
    }
    screens.set(id, screen === 'grid' || screen === 'focus' ? screen : 'none')
  })
  ipcMain.handle('gridView:read', (event) =>
    isFullTrustUIRenderer(event.sender) ? readGridViewState() : null
  )
  // Resolves true once this write (and every earlier one) is on disk.
  ipcMain.handle('gridView:write', (event, raw: unknown) => {
    if (!isFullTrustUIRenderer(event.sender)) {
      return false
    }
    const write = writes.then(
      () => writeGridViewState(raw),
      () => writeGridViewState(raw)
    )
    writes = write
    return write.then(
      () => true,
      (error: unknown) => {
        console.warn('[grid-view] could not save the grid view', error)
        return false
      }
    )
  })
}
