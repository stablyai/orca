import { useEffect, useRef } from 'react'
import type { editor } from 'monaco-editor'
import { monaco } from '@/lib/editor/monaco/monaco-setup'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { getRuntimeGitBlame } from '@/runtime/source-control/git/runtime-git-blame-client'
import type { GitBlameResult } from '../../../../../shared/git/blame/git-blame-types'
import { canUseChangesModeForFile } from '../view-mode/editor-panel-file-mode'
import { mapBufferLinesToHead, splitBlameLines, UNCOMMITTED_LINE } from './blame-line-mapping'
import {
  releaseFocusedLineBlame,
  getFocusedLineBlame,
  publishFocusedLineBlame,
  type LineBlame
} from './git-blame-line-store'
import { blameHoverMarkdown, formatLineBlameSummary } from './git-blame-presentation'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import { resolveGitBlameTarget, type GitBlameTarget } from './git-blame-target'

type ReadyBlame = Extract<GitBlameResult, { kind: 'ready' }>
type LoadedBlame = {
  blame: ReadyBlame
  headLines: ReturnType<typeof splitBlameLines>
  target: GitBlameTarget
}

// The gap is part of the injected text, not a CSS margin, so the caret at the start of it stays
// flush with the code. Non-breaking spaces never render as `renderWhitespace` dots.
const INLINE_BLAME_GAP = '\u00a0'.repeat(5)

function commitIndexForHeadLine(ranges: number[], headLine: number): number {
  const line = headLine + 1
  let low = 0
  let high = ranges.length / 3 - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const start = ranges[mid * 3]
    if (line < start) {
      high = mid - 1
    } else if (line >= start + ranges[mid * 3 + 1]) {
      low = mid + 1
    } else {
      return ranges[mid * 3 + 2]
    }
  }
  return -1
}

/**
 * Blame for the cursor line: an inline annotation when enabled, and the focused-line store the
 * status bar reads. Blame reuses verified baseline inputs; edits remap onto the HEAD text instead.
 */
export function useMonacoGitBlame(params: {
  mountedEditor: editor.IStandaloneCodeEditor | null
  fileId: string
  passiveMirror: boolean | undefined
  inlineEnabled: boolean
}): void {
  const { mountedEditor, fileId, passiveMirror, inlineEnabled } = params
  const eligible = useAppStoreKey('openFiles', (openFiles) => {
    const file = openFileIndex(openFiles).get(fileId)
    return !!file && canUseChangesModeForFile(file)
  })
  const statusBarEnabled = useAppStoreFields(
    ['statusBarVisible', 'statusBarItems'],
    (state) => state.statusBarVisible && state.statusBarItems.includes('git-blame')
  )
  const enabled = eligible && !passiveMirror && (inlineEnabled || statusBarEnabled)

  // Survives inline-toggle reruns; a different file or HEAD replaces it on the next load.
  const loadedRef = useRef<LoadedBlame | null>(null)

  useEffect(() => {
    const ed = mountedEditor
    if (!ed || !enabled) {
      loadedRef.current = null
      return
    }
    const ownerId = ed.getId()
    const decorations = ed.createDecorationsCollection()
    let mapping: { versionId: number; lines: Int32Array | null } | null = null
    let typing = false
    let loading = true
    let disposed = false
    let headKey: string | null = null
    // Blame owed while inactive; the pane loads it once it becomes active.
    let loadOwed = false

    const lineBlameAtCursor = (): LineBlame | null => {
      const loaded = loadedRef.current
      const model = ed.getModel()
      const position = ed.getPosition()
      if (!loaded || !model || !position) {
        return null
      }
      const versionId = model.getAlternativeVersionId()
      if (mapping?.versionId !== versionId) {
        mapping = {
          versionId,
          lines: mapBufferLinesToHead(loaded.headLines, model.getLinesContent())
        }
      }
      const headLine = mapping.lines?.[position.lineNumber - 1]
      if (headLine === undefined) {
        return null
      }
      if (headLine === UNCOMMITTED_LINE) {
        return { kind: 'uncommitted' }
      }
      const commit = loaded.blame.commits[commitIndexForHeadLine(loaded.blame.ranges, headLine)]
      return commit ? { kind: 'commit', commit } : null
    }

    // The status bar shows blame only for the front editor tab; a terminal or browser in front keeps
    // the remembered file id.
    const isFrontFile = (state: { activeTabType: string; activeFileId: string | null }): boolean =>
      state.activeTabType === 'editor' && state.activeFileId === fileId

    // The focused pane is active; the active file also takes over from another file or a closed
    // tab, but never from a live split pane of itself.
    const isActivePane = (): boolean => {
      const current = getFocusedLineBlame()
      return (
        ed.hasTextFocus() ||
        current?.ownerId === ownerId ||
        (useAppStore.getState().activeFileId === fileId &&
          (!current || current.fileId !== fileId || current.released))
      )
    }

    const publish = (line: LineBlame | null): void => {
      const current = getFocusedLineBlame()
      if (line) {
        const loaded = loadedRef.current
        publishFocusedLineBlame({
          ownerId,
          fileId,
          line,
          stale: false,
          released: false,
          git: loaded?.target.git ?? null,
          repoSubpath: loaded?.blame.repoSubpath
        })
      } else if (current && (typing || loading)) {
        // Keep the last value, dimmed, so the status bar doesn't shift while typing or loading.
        publishFocusedLineBlame({ ...current, ownerId, fileId, stale: true, released: false })
      } else {
        publishFocusedLineBlame(null)
      }
    }

    const update = (): void => {
      // Inactive panes do no work: a split of the same file would otherwise remap per keystroke.
      if (!isActivePane()) {
        decorations.clear()
        return
      }
      const position = ed.getPosition()
      const line = typing ? null : lineBlameAtCursor()
      if (!line || !position || !inlineEnabled) {
        decorations.clear()
      } else {
        const column = ed.getModel()?.getLineMaxColumn(position.lineNumber) ?? 1
        decorations.set([
          {
            range: {
              startLineNumber: position.lineNumber,
              startColumn: column,
              endLineNumber: position.lineNumber,
              endColumn: column
            },
            options: {
              showIfCollapsed: true,
              after: {
                content: INLINE_BLAME_GAP + formatLineBlameSummary(line),
                inlineClassName: 'orca-git-blame-inline',
                // End and clicks past the line end would otherwise put the caret after the blame.
                cursorStops: monaco.editor.InjectedTextCursorStops.Left
              },
              ...(line.kind === 'commit' ? { hoverMessage: blameHoverMarkdown(line.commit) } : {})
            }
          }
        ])
      }
      publish(line)
    }

    // Main revalidates the committed baseline and ignore inputs before reusing cached attribution.
    const loads = { generation: 0 }
    // `focus`: HEAD probably unchanged, so a failed reply keeps blame. `status`: the HEAD entry
    // appeared or vanished, so HEAD may have moved. `headMoved`: it did; hide the old baseline now.
    const load = (reason: 'focus' | 'status' | 'headMoved'): void => {
      // Invalidate any pending reply first, including when no target resolves below.
      loads.generation += 1
      const generation = loads.generation
      const state = useAppStore.getState()
      const file = openFileIndex(state.openFiles).get(fileId)
      const target = file ? resolveGitBlameTarget(state, file) : null
      headKey = target?.git.worktreeId ?? null
      if (!target) {
        loading = false
        loadedRef.current = null
        update()
        return
      }
      if (reason === 'headMoved' && loadedRef.current) {
        // The old baseline no longer matches HEAD: hide it (the status bar dims) until the reply.
        loading = true
        loadedRef.current = null
        mapping = null
        update()
      }
      // Only the focused or front editor runs git: hidden worktrees and other splits stay mounted.
      // `headKey` is set above so a deferred editor still sees HEAD move.
      if (!ed.hasTextFocus() && !(isFrontFile(state) && isActivePane())) {
        loadOwed = true
        return
      }
      loadOwed = false
      const known = loadedRef.current
      const sameFile =
        known !== null &&
        known.target.git.worktreeId === target.git.worktreeId &&
        known.target.git.worktreePath === target.git.worktreePath &&
        known.target.relativePath === target.relativePath
      // A verified baseline token lets a focus reload avoid resending unchanged attribution.
      const knownHeadOid = sameFile ? known.blame.headOid : undefined
      void getRuntimeGitBlame(target.git, target.relativePath, knownHeadOid).then((result) => {
        if (disposed || generation !== loads.generation) {
          return
        }
        loading = false
        const previous = loadedRef.current
        const keep =
          sameFile &&
          previous &&
          (result.kind === 'unchanged' ||
            // Only a failed focus reload keeps blame; HEAD may have moved otherwise.
            (result.kind === 'unavailable' && reason === 'focus') ||
            (result.kind === 'ready' && result.headOid === previous.blame.headOid))
        if (keep) {
          // Repo ownership can change without HEAD moving (a retargeted link), so adopt the new one.
          const repoSubpath =
            result.kind === 'ready' || (result.kind === 'unchanged' && 'repoSubpath' in result)
              ? result.repoSubpath
              : previous.blame.repoSubpath
          loadedRef.current = { ...previous, blame: { ...previous.blame, repoSubpath }, target }
          // The target can resolve later (a child repo's worktree id), so refresh the click target.
          update()
          return
        }
        loadedRef.current =
          result.kind === 'ready'
            ? { blame: result, headLines: splitBlameLines(result.headText), target }
            : null
        mapping = null
        update()
      })
    }

    const disposables = [
      ed.onDidChangeModelContent((event) => {
        // Only the user's own typing hides blame; agent writes and format-on-save don't. Undo and
        // redo restore known text and move the cursor with no explicit reason, so show it at once.
        if (event.isUndoing || event.isRedoing) {
          typing = false
        } else if (ed.hasTextFocus()) {
          typing = true
        }
        update()
      }),
      ed.onDidChangeCursorPosition((event) => {
        if (
          event.reason === monaco.editor.CursorChangeReason.Explicit ||
          event.source === 'mouse'
        ) {
          typing = false
        }
        update()
      }),
      // Commits made in a terminal or in a child repo surface when the user returns to the editor.
      ed.onDidFocusEditorText(() => {
        update()
        load(loadOwed ? 'status' : 'focus')
      })
    ]
    const unsubscribeHead = useAppStore.subscribe((state, previous) => {
      if (isFrontFile(state) && !isFrontFile(previous)) {
        if (loadOwed) {
          load('status')
          return
        }
        // Back to an already-loaded split: show its blame without waiting for a cursor move.
        update()
      }
      const before = headKey ? previous.gitStatusHeadByWorktree[headKey] : undefined
      const after = headKey ? state.gitStatusHeadByWorktree[headKey] : undefined
      if (before === after) {
        return
      }
      // The first status after launch, or a failed status read, isn't HEAD moving: no flicker.
      load(before !== undefined && after !== undefined ? 'headMoved' : 'status')
    })
    update()
    load('status')
    return () => {
      disposed = true
      for (const disposable of disposables) {
        disposable.dispose()
      }
      unsubscribeHead()
      decorations.clear()
      // Dimmed, not cleared: the next active editor takes it over without the status bar shifting.
      releaseFocusedLineBlame(ownerId)
    }
  }, [mountedEditor, enabled, fileId, inlineEnabled])
}
