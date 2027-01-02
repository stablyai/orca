import { useEffect, useMemo, useRef } from 'react'
import type { editor } from 'monaco-editor'
import { monaco } from '@/lib/editor/monaco/monaco-setup'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { getRuntimeGitBlame } from '@/runtime/source-control/git/runtime-git-blame-client'
import {
  commitIndexForHeadLine,
  mapBufferLinesToHead,
  NEW_FILE_BLAME,
  splitBlameLines,
  UNCOMMITTED_LINE,
  type ReadyBlame
} from './blame-line-mapping'
import {
  claimBlameFocus,
  onBlameFocusLost,
  releaseFocusedLineBlame,
  getFocusedLineBlame,
  publishFocusedLineBlame,
  type LineBlame
} from './git-blame-line-store'
import { inlineBlameDecoration } from './inline-blame-decoration'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import {
  resolveGitBlameSubject,
  resolveGitBlameTarget,
  type GitBlameSection,
  type GitBlameSubject,
  type GitBlameTarget
} from './git-blame-target'

type LoadedBlame = {
  blame: ReadyBlame
  headLines: ReturnType<typeof splitBlameLines>
  target: GitBlameTarget
  section: GitBlameSection | undefined
  hasUncommittedText: boolean
}

/**
 * Blame for the cursor line: an inline annotation when enabled, and the focused-line store the
 * status bar reads. Blame reuses verified baseline inputs; edits remap onto the HEAD text instead.
 */
export function useMonacoGitBlame(params: {
  mountedEditor: editor.ICodeEditor | null
  fileId: string
  passiveMirror?: boolean
  /** Set when the editor is a diff's new side. Changes mode shows one in an `edit` tab. */
  isDiff?: boolean
  /** Set when the editor shows one file of the combined diff tab `fileId`. */
  section?: GitBlameSection
}): void {
  const { mountedEditor, fileId, passiveMirror, isDiff = false, section } = params
  const inlineEnabled = useAppStoreKey('settings', (s) => s?.editorInlineBlame === true)
  const isSection = section !== undefined
  const sectionPath = section?.path ?? ''
  const sectionOldPath = section?.oldPath
  const sectionArea = section?.area
  const blameSection = useMemo<GitBlameSection | undefined>(
    () =>
      isSection ? { path: sectionPath, oldPath: sectionOldPath, area: sectionArea } : undefined,
    [isSection, sectionPath, sectionOldPath, sectionArea]
  )
  const eligible = useAppStoreKey('openFiles', (openFiles) => {
    const file = openFileIndex(openFiles).get(fileId)
    return !!file && resolveGitBlameSubject(file, blameSection) !== null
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
    // Git status can change a mounted section's rename source, which changes the path to blame.
    if (loadedRef.current?.section !== blameSection) {
      loadedRef.current = null
    }
    const ownerId = ed.getId()
    const decorations = ed.createDecorationsCollection()
    let mapping: { versionId: number; lines: Int32Array | null } | null = null
    let typing = false
    let loading = true
    let disposed = false
    let headKey: string | null = null
    let blamedPath: string | undefined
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
        return loaded.hasUncommittedText ? { kind: 'uncommitted' } : null
      }
      const commit = loaded.blame.commits[commitIndexForHeadLine(loaded.blame.ranges, headLine)]
      return commit ? { kind: 'commit', commit } : null
    }

    // The status bar shows blame only for the front editor tab; a terminal or browser in front keeps
    // the remembered file id.
    const isFrontFile = (state: { activeTabType: string; activeFileId: string | null }): boolean =>
      state.activeTabType === 'editor' && state.activeFileId === fileId

    // The focused pane is active; the active file also takes over from another file or a closed
    // tab, but never from a live split pane of itself. A combined diff's files share one tab, so
    // only focus picks among them.
    const isActivePane = (): boolean => {
      const current = getFocusedLineBlame()
      return (
        ed.hasTextFocus() ||
        current?.ownerId === ownerId ||
        (!blameSection &&
          useAppStore.getState().activeFileId === fileId &&
          (!current || current.fileId !== fileId || current.released))
      )
    }

    const publish = (line: LineBlame | null): void => {
      const current = getFocusedLineBlame()
      if (line) {
        const git = loadedRef.current?.target.git ?? null
        publishFocusedLineBlame({ ownerId, fileId, line, stale: false, released: false, git })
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
        decorations.set([inlineBlameDecoration(line, position.lineNumber, column)])
      }
      publish(line)
    }

    const subjectIn = (state: AppState): GitBlameSubject | null => {
      const file = openFileIndex(state.openFiles).get(fileId)
      const statusEntries = isDiff && file ? state.gitStatusByWorktree[file.worktreeId] : undefined
      return file ? resolveGitBlameSubject(file, blameSection, statusEntries) : null
    }

    // Main revalidates the committed baseline and ignore inputs before reusing cached attribution.
    const loads = { generation: 0 }
    // `focus`: HEAD probably unchanged, so a failed reply keeps blame. `status`: the HEAD entry
    // appeared or vanished, so HEAD may have moved. `headMoved`: it did, or the path to blame changed;
    // hide the old baseline now.
    const load = (reason: 'focus' | 'status' | 'headMoved'): void => {
      // Invalidate any pending reply first, including when no target resolves below.
      loads.generation += 1
      const generation = loads.generation
      const state = useAppStore.getState()
      const subject = subjectIn(state)
      const target = subject ? resolveGitBlameTarget(state, subject.file) : null
      blamedPath = subject?.file.filePath
      headKey = target?.git.worktreeId ?? null
      if (!subject || !target) {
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
      void getRuntimeGitBlame(target.git, target.relativePath, knownHeadOid).then((reply) => {
        if (disposed || generation !== loads.generation) {
          return
        }
        // A file editor can hold an ignored file, so only a diff calls a file HEAD lacks uncommitted.
        const isNewFile = reply.kind === 'untracked' && isDiff && subject.hasUncommittedText
        const result = isNewFile ? NEW_FILE_BLAME : reply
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
          loadedRef.current = { ...previous, target }
          // The target can resolve later (a child repo's worktree id), so refresh the click target.
          update()
          return
        }
        loadedRef.current =
          result.kind === 'ready'
            ? {
                blame: result,
                // Splitting '' gives a committed final row, but a new file has no committed rows.
                headLines: isNewFile ? { lines: [] } : splitBlameLines(result.headText),
                target,
                section: blameSection,
                hasUncommittedText: subject.hasUncommittedText
              }
            : null
        mapping = null
        update()
      })
    }

    const disposables = [
      // A diff swaps models when its content reloads; version ids don't compare across models.
      ed.onDidChangeModel(() => {
        mapping = null
        typing = false
        if (ed.getModel()) {
          update()
        }
      }),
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
        claimBlameFocus({ ownerId, fileId })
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
      // Staging or unstaging a rename changes the path to blame without moving HEAD.
      const mayHaveMovedPath =
        isDiff &&
        (state.gitStatusByWorktree !== previous.gitStatusByWorktree ||
          state.openFiles !== previous.openFiles)
      if (mayHaveMovedPath && subjectIn(state)?.file.filePath !== blamedPath) {
        load('headMoved')
        return
      }
      const before = headKey ? previous.gitStatusHeadByWorktree[headKey] : undefined
      const after = headKey ? state.gitStatusHeadByWorktree[headKey] : undefined
      if (before === after) {
        return
      }
      // The first status after launch, or a failed status read, isn't HEAD moving: no flicker.
      load(before !== undefined && after !== undefined ? 'headMoved' : 'status')
    })
    // Only one editor of a tab shows blame: the others keep a cursor line but clear theirs.
    const unsubscribeFocusLost = onBlameFocusLost({ ownerId, fileId }, () => decorations.clear())
    // The editor can take focus before this effect listens for it.
    if (ed.hasTextFocus()) {
      claimBlameFocus({ ownerId, fileId })
    }
    update()
    load('status')
    return () => {
      disposed = true
      for (const disposable of disposables) {
        disposable.dispose()
      }
      unsubscribeHead()
      unsubscribeFocusLost()
      decorations.clear()
      // Dimmed, not cleared: the next active editor takes it over without the status bar shifting.
      releaseFocusedLineBlame(ownerId)
    }
  }, [mountedEditor, enabled, fileId, inlineEnabled, isDiff, blameSection])
}
