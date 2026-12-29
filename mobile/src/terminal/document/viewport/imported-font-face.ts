import type { TerminalDocumentScope } from '../document-scope'
import { readImportedTerminalFont } from '../../fonts/imported-terminal-font'
import { commitTerminalFont } from './text-scaling'

type SharedFace = { family: string; loaded: Promise<FontFace>; refs: number }

// Why shared: a page hosts every pane's document on one `document.fonts`, so one face per file
// is decoded once and outlives any single pane; a WebView's document holds just its own.
let sharedFacesById: Map<string, SharedFace> | null = null
let nextImportedFamilyId = 0

function sharedFaces(): Map<string, SharedFace> {
  return (sharedFacesById ??= new Map())
}

// Why: rows take their height from the first family that covers a space, so an icon-only
// file leading the stack would restyle every line of the picked font.
const BEYOND_LATIN_RANGE = 'U+80-10FFFF'

function drawsLatin(family: string): boolean {
  const context = document.createElement('canvas').getContext('2d')
  if (!context) {
    return true
  }
  const width = (fallback: string) => {
    context.font = `40px "${family}", ${fallback}`
    return context.measureText('W').width
  }
  return width('monospace') === width('serif')
}

async function loadFace(family: string, source: string): Promise<FontFace> {
  const face = await new FontFace(family, source).load()
  document.fonts.add(face)
  if (drawsLatin(family)) {
    return face
  }
  // A second face, not `face.unicodeRange =`: Chrome 124 keeps a loaded face's first range.
  const ranged = await new FontFace(family, source, { unicodeRange: BEYOND_LATIN_RANGE }).load()
  document.fonts.delete(face)
  document.fonts.add(ranged)
  return ranged
}

function acquireFace(id: string, source: string): SharedFace {
  let shared = sharedFaces().get(id)
  if (!shared) {
    const family = `Orca Imported Font ${++nextImportedFamilyId}`
    shared = { family, loaded: loadFace(family, `url(${source})`), refs: 0 }
    sharedFaces().set(id, shared)
  }
  shared.refs++
  return shared
}

function releaseFace(id: string | null) {
  const shared = id === null ? undefined : sharedFaces().get(id)
  if (id === null || !shared || --shared.refs > 0) {
    return
  }
  sharedFaces().delete(id)
  shared.loaded.then(
    (face) => {
      try {
        document.fonts.delete(face)
      } catch {}
    },
    () => {}
  )
}

function commitImportedFamily(
  scope: TerminalDocumentScope,
  id: string | null,
  family: string | null
) {
  releaseFace(scope.importedFontId)
  scope.importedFontId = id
  scope.importedFontFamily = family
  commitTerminalFont(scope, scope.terminalFontFamily)
}

// The face joins the family only once loaded: xterm measures cells once per family and would keep the fallback's.
export function applyImportedTerminalFont(scope: TerminalDocumentScope, value: unknown) {
  const font = readImportedTerminalFont(value)
  const request = ++scope.importedFontRequest
  if (!font) {
    if (scope.importedFontId !== null) {
      commitImportedFamily(scope, null, null)
    }
    return
  }
  if (font.id === scope.importedFontId) {
    return
  }
  if (typeof FontFace !== 'function' || !document.fonts) {
    return
  }
  let shared: SharedFace
  try {
    shared = acquireFace(font.id, font.source)
  } catch {
    return
  }
  shared.loaded.then(
    () => {
      if (request === scope.importedFontRequest) {
        commitImportedFamily(scope, font.id, shared.family)
      } else {
        releaseFace(font.id)
      }
    },
    // A file the browser cannot decode leaves the terminal on what it drew before.
    () => releaseFace(font.id)
  )
}

export function stopImportedTerminalFont(scope: TerminalDocumentScope) {
  scope.importedFontRequest++
  releaseFace(scope.importedFontId)
  scope.importedFontId = null
  scope.importedFontFamily = null
}
