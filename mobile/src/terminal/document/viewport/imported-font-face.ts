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

function acquireFace(id: string, source: string): SharedFace {
  let shared = sharedFaces().get(id)
  if (!shared) {
    const family = `Orca Imported Font ${++nextImportedFamilyId}`
    const face = new FontFace(family, `url(${source})`)
    const loaded = face.load().then((ready) => {
      document.fonts.add(ready)
      return ready
    })
    shared = { family, loaded, refs: 0 }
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
