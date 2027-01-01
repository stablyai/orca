import type { MutableRefObject } from 'react'
import type { Editor } from '@tiptap/react'
import { reconcileRichMarkdownBlockSource } from './rich-markdown-block-source'
import { setRichMarkdownCommittedSource } from './rich-markdown-source-blocks'
import { extractFrontMatter, keepDelimitersInBody } from '#shared/markdown/markdown-front-matter'
import {
  reconcileSerializedMarkdown,
  restoreMarkdownSourceEol
} from '#shared/markdown/rich-markdown-source/rich-markdown-source-reconcile'

type RichMarkdownReconcileRefs = {
  /** Source-style baseline, advanced by each serialization commit. */
  originalSourceRef: MutableRefObject<string>
  /** Canonical serialization of `originalSourceRef` (getMarkdown of the unedited doc). */
  baseCanonicalRef: MutableRefObject<string>
  /** Last reconciled output; gates external-change reload echoes. */
  lastCommittedMarkdownRef: MutableRefObject<string>
}

type RichMarkdownSerializationCommit = {
  /** Bytes to persist to disk (reconciled, or last committed on a torn-down editor). */
  markdown: string
  /** False when the editor was torn down before serializing (refs left untouched). */
  didSerialize: boolean
}

// Room for the last few states of the largest file that opens in this editor.
const COMMITTED_SOURCES_CAP_CODE_UNITS = 8_000_000

/** Source by canonical text for the loaded state and the latest ones, for undo to give back. */
const committedSources = new WeakMap<Editor, Map<string, string>>()

function readCommittedSources(editor: Editor, refs: RichMarkdownReconcileRefs) {
  const loaded = refs.originalSourceRef.current
  const canonical = refs.baseCanonicalRef.current
  const sources = committedSources.get(editor)
  if (sources?.get(canonical) === loaded) {
    return sources
  }
  // First commit, or the file was reloaded: spelling from before the reload must not come back.
  const reloaded = new Map([[canonical, loaded]])
  committedSources.set(editor, reloaded)
  return reloaded
}

function rememberCommittedSource(
  sources: Map<string, string>,
  canonical: string,
  source: string
): void {
  const [loaded] = sources.keys()
  if (canonical !== loaded) {
    sources.delete(canonical)
    sources.set(canonical, source)
  }
  let size = 0
  for (const [key, value] of sources) {
    size += key.length + value.length
  }
  for (const [key, value] of sources) {
    if (size <= COMMITTED_SOURCES_CAP_CODE_UNITS || sources.size <= 3) {
      return
    }
    if (key !== loaded) {
      sources.delete(key)
      size -= key.length + value.length
    }
  }
}

/** Reconcile every serialized edit toward source style and advance refs together for the next incremental edit. */
export function commitRichMarkdownSerialization(
  editor: Editor | null,
  refs: RichMarkdownReconcileRefs,
  roundTrip: (markdown: string) => string | null
): RichMarkdownSerializationCommit {
  let edited: string | undefined
  try {
    edited = editor?.getMarkdown()
  } catch {
    // Destruction between scheduling and serialization must not crash save/restart flushing.
    edited = undefined
  }
  if (!editor || edited === undefined) {
    return { markdown: refs.lastCommittedMarkdownRef.current, didSerialize: false }
  }

  const sources = readCommittedSources(editor, refs)
  const committed = sources.get(edited)
  let reconciled: string
  try {
    reconciled =
      committed ??
      reconcileSerializedMarkdown({
        originalSource: refs.originalSourceRef.current,
        baseCanonical: refs.baseCanonicalRef.current,
        edited,
        roundTrip
      })
  } catch (error) {
    // Why: style reconciliation is best-effort; preserve content and source EOL when it fails.
    console.error('[editor] markdown reconcile failed; falling back to canonical output', error)
    reconciled = restoreMarkdownSourceEol(edited, refs.originalSourceRef.current)
  }

  if (
    committed === undefined &&
    reconciled === restoreMarkdownSourceEol(edited, refs.originalSourceRef.current)
  ) {
    const preserved = reconcileRichMarkdownBlockSource(
      editor,
      refs.originalSourceRef.current,
      edited,
      { roundTrip }
    )
    if (preserved !== null) {
      reconciled = preserved
    }
  }

  // A body that was loaded like this stands behind the front matter of its file.
  if (!extractFrontMatter(refs.originalSourceRef.current)) {
    reconciled = keepDelimitersInBody(reconciled)
  }

  rememberCommittedSource(sources, edited, reconciled)
  refs.originalSourceRef.current = reconciled
  // Reconciled output is semantically equal to edited, whose canonical form seeds the next reconciliation.
  refs.baseCanonicalRef.current = edited
  // External-change guards need the exact reconciled output, not its canonical representation.
  refs.lastCommittedMarkdownRef.current = reconciled
  if (editor) {
    setRichMarkdownCommittedSource(editor, reconciled)
  }
  return { markdown: reconciled, didSerialize: true }
}
