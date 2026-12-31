import { createContext } from 'react'
import type { editor } from 'monaco-editor'
import type { DiffLayout, Lines, SearchSelection } from './diff-search-types'

type Diff = editor.IStandaloneDiffEditor

// The public visible ranges exclude offscreen lines too. Only folded areas are out of scope.
function hiddenAreas(
  pane: editor.ICodeEditor & {
    _getViewModel?: () => {
      getHiddenAreas?: () => { startLineNumber: number; endLineNumber: number }[]
    } | null
  }
): Lines[] | undefined {
  const view = pane._getViewModel?.()
  return view
    ?.getHiddenAreas?.()
    .map((r) => ({ start: r.startLineNumber, end: r.endLineNumber + 1 }))
}

export function isInline(diff: Diff): boolean {
  const host = diff.getContainerDomNode()
  return (
    !host.matches('.monaco-diff-editor.side-by-side') &&
    !host.querySelector('.monaco-diff-editor.side-by-side')
  )
}

function readLayout(diff: Diff): DiffLayout | undefined {
  const changes = diff.getLineChanges()
  const original = hiddenAreas(diff.getOriginalEditor())
  const modified = hiddenAreas(diff.getModifiedEditor())
  if (!changes || !original || !modified) {
    return
  }
  const lines = (start: number, end: number): Lines =>
    end === 0 ? { start: start + 1, end: start + 1 } : { start, end: end + 1 }
  return {
    changes: changes.map((c) => ({
      original: lines(c.originalStartLineNumber, c.originalEndLineNumber),
      modified: lines(c.modifiedStartLineNumber, c.modifiedEndLineNumber)
    })),
    hidden: { original, modified },
    inline: isInline(diff)
  }
}

export class DiffSearchEditors {
  readonly mounted = new Map<string, Diff>()
  onChange?: () => void
  private readonly layouts = new WeakMap<Diff, DiffLayout>()

  layout(diff: Diff): DiffLayout | undefined {
    const cached = this.layouts.get(diff)
    if (cached) {
      return cached
    }
    const layout = readLayout(diff)
    if (layout) {
      this.layouts.set(diff, layout)
    }
    return layout
  }

  register(key: string, diff: Diff): void {
    this.mounted.set(key, diff)
    const notify = (): void => {
      this.layouts.delete(diff)
      this.onChange?.()
    }
    const modified = diff.getModifiedEditor()
    const subs = [
      diff.onDidUpdateDiff(notify),
      diff.getOriginalEditor().onDidChangeHiddenAreas(notify),
      modified.onDidChangeHiddenAreas(notify),
      modified.onDidLayoutChange(notify)
    ]
    modified.onDidDispose(() => {
      for (const sub of subs) {
        sub.dispose()
      }
      if (this.mounted.get(key) === diff) {
        this.mounted.delete(key)
        notify()
      }
    })
    notify()
  }

  selection(target: HTMLElement): { selection: SearchSelection; text: string } | undefined {
    for (const [key, diff] of this.mounted) {
      for (const side of ['original', 'modified'] as const) {
        const pane = side === 'original' ? diff.getOriginalEditor() : diff.getModifiedEditor()
        if (!pane.getContainerDomNode().contains(target)) {
          continue
        }
        const range = pane.getSelection()
        const model = pane.getModel()
        if (!range || range.isEmpty() || !model) {
          return
        }
        return {
          selection: { key, side, range },
          text: model.getValueInRange(range).replace(/\r\n?/g, '\n')
        }
      }
    }
    return undefined
  }
}

export const DiffSearchEditorsContext = createContext<DiffSearchEditors | null>(null)
