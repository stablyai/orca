import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { DecorationSet, type EditorView } from '@tiptap/pm/view'
import {
  readMarkdownSyntax,
  type MarkdownBlocks,
  type MarkdownSyntax
} from './native-chat-composer-markdown-syntax'
import { promptTextIndex, type PromptTextIndex } from './native-chat-composer-text-index'
import {
  createComposerCodeHighlights,
  type ComposerCodeHighlights
} from './native-chat-composer-code-highlights'
import {
  markerDecorations,
  markerVisibility,
  styleDecorations
} from './native-chat-composer-markdown-decorations'
import { mountedEditorView } from '../native-chat-mounted-editor-view'
import './native-chat-composer-markdown.css'

/** A code block's language button, by the line of its opening fence. */
export type ComposerCodeLanguageRequest = {
  anchor: DOMRect
  line: number
  language: string
}

type ComposerMarkdownSettings = {
  enabled: boolean
  onPickLanguage: ((request: ComposerCodeLanguageRequest) => void) | null
}

type Styling = {
  enabled: boolean
  focused: boolean
  index: PromptTextIndex | null
  syntax: MarkdownSyntax | null
  blocks: MarkdownBlocks
  styles: DecorationSet
}

const stylingKey = new PluginKey<Styling>('nativeChatMarkdownStyling')
const markersKey = new PluginKey<Markers>('nativeChatMarkdownMarkers')

type Markers = { visibility: string; set: DecorationSet }
// Composer editors outlive the components that show them, so settings live by editor.
const settingsByEditor = new WeakMap<Editor, ComposerMarkdownSettings>()

/** Points an editor's Markdown styling at the setting and the mounted composer's language picker. */
export function configureComposerMarkdown(
  editor: Editor,
  settings: ComposerMarkdownSettings
): void {
  settingsByEditor.set(editor, settings)
  const view = mountedEditorView(editor)
  if (view && stylingKey.getState(view.state)?.enabled !== settings.enabled) {
    view.dispatch(view.state.tr.setMeta(stylingKey, true))
  }
}

/** Rewrites a code block's language, as typing it after the fence would. The block is found
 *  again by its fence line, so edits made while the picker was open are respected. */
export function setComposerCodeLanguage(editor: Editor, line: number, language: string): void {
  const view = mountedEditorView(editor)
  const styling = view && stylingKey.getState(view.state)
  const block = styling?.syntax?.code.find((code) => code.open === line)
  if (view?.editable && styling?.index && block) {
    const { index } = styling
    const { tr } = view.state
    view.dispatch(
      tr.insertText(language, index.position(block.info.from), index.position(block.info.to))
    )
  }
}

/** Live Markdown styling drawn as decorations over the unchanged plain-text document, so drafts
 *  and what the agent receives stay exactly what was typed. */
export const NativeChatComposerMarkdown = Extension.create({
  name: 'nativeChatComposerMarkdown',
  addProseMirrorPlugins() {
    const { editor } = this
    const settings = (): ComposerMarkdownSettings | undefined => settingsByEditor.get(editor)
    let view: EditorView | null = null
    let refreshQueued = false
    const highlights = createComposerCodeHighlights(() => {
      if (!refreshQueued) {
        refreshQueued = true
        queueMicrotask(() => {
          refreshQueued = false
          if (view && !view.isDestroyed) {
            view.dispatch(view.state.tr.setMeta(stylingKey, true))
          }
        })
      }
    })
    const setFocused = (target: EditorView, focused: boolean): boolean => {
      if (stylingKey.getState(target.state)?.focused !== focused) {
        target.dispatch(target.state.tr.setMeta(stylingKey, { focused }))
      }
      return false
    }
    return [
      new Plugin<Styling>({
        key: stylingKey,
        state: {
          init: () => ({
            enabled: false,
            focused: false,
            index: null,
            syntax: null,
            blocks: new Map(),
            styles: DecorationSet.empty
          }),
          apply: (tr, previous, _old, state) =>
            applyStyling(tr, previous, state, settings()?.enabled === true, highlights)
        },
        view: (editorView) => {
          view = editorView
          return {
            // A composer switching drafts swaps in fresh plugin state, unstyled and unfocused.
            update: (current) => {
              const styling = stylingKey.getState(current.state)
              if (
                styling &&
                (styling.enabled !== (settings()?.enabled === true) ||
                  styling.focused !== current.hasFocus())
              ) {
                queueMicrotask(() => {
                  if (!current.isDestroyed) {
                    current.dispatch(
                      current.state.tr.setMeta(stylingKey, { focused: current.hasFocus() })
                    )
                  }
                })
              }
            },
            destroy: () => {
              view = null
              highlights.keep(new Set())
            }
          }
        },
        props: {
          decorations: (state) => stylingKey.getState(state)?.styles,
          handleDOMEvents: {
            focus: (target) => setFocused(target, true),
            blur: (target) => setFocused(target, false),
            mousedown: (target, event) => handleStylingClick(target, event, settings()),
            // Styling held still through the composition; redraw it for the committed text.
            compositionend: (target) => {
              setTimeout(() => {
                if (!target.isDestroyed) {
                  target.dispatch(target.state.tr.setMeta(stylingKey, true))
                }
              })
              return false
            }
          }
        }
      }),
      new Plugin<Markers>({
        key: markersKey,
        state: {
          init: () => ({ visibility: '', set: DecorationSet.empty }),
          apply: (tr, previous, _old, state) => {
            // An IME composition keeps the layout it started with; ProseMirror redraws otherwise.
            if (tr.getMeta('composition') !== undefined) {
              return { visibility: '', set: previous.set.map(tr.mapping, tr.doc) }
            }
            if (!tr.docChanged && !tr.selectionSet && tr.getMeta(stylingKey) === undefined) {
              return previous
            }
            const { index, syntax, focused } = stylingKey.getState(state)!
            if (!index || !syntax) {
              return { visibility: '', set: DecorationSet.empty }
            }
            const { from, to } = state.selection
            const caret = focused ? { from: index.offset(from), to: index.offset(to) } : null
            const visibility = markerVisibility(index, syntax, caret)
            // A caret move that reveals nothing new keeps the set as it is.
            if (
              !tr.docChanged &&
              tr.getMeta(stylingKey) === undefined &&
              visibility === previous.visibility
            ) {
              return previous
            }
            return { visibility, set: markerDecorations(state, index, syntax, visibility) }
          }
        },
        props: { decorations: (state) => markersKey.getState(state)?.set }
      })
    ]
  }
})

function applyStyling(
  tr: Transaction,
  previous: Styling,
  state: EditorState,
  enabled: boolean,
  highlights: ComposerCodeHighlights
): Styling {
  const meta = tr.getMeta(stylingKey) as { focused?: boolean } | true | undefined
  const focused = typeof meta === 'object' ? (meta.focused ?? previous.focused) : previous.focused
  if (!enabled) {
    highlights.keep(new Set())
    return {
      enabled,
      focused,
      index: null,
      syntax: null,
      blocks: new Map(),
      styles: DecorationSet.empty
    }
  }
  if (tr.getMeta('composition') !== undefined) {
    return { ...previous, focused, styles: previous.styles.map(tr.mapping, tr.doc) }
  }
  if (!tr.docChanged && meta !== true && previous.enabled) {
    return { ...previous, focused }
  }
  const index = promptTextIndex(state.doc)
  const read = index && readMarkdownSyntax(index.text, previous.blocks)
  const syntax = read?.syntax ?? null
  return {
    enabled,
    focused,
    index,
    syntax,
    blocks: read?.blocks ?? new Map(),
    styles:
      index && syntax
        ? DecorationSet.create(state.doc, styleDecorations(index, syntax, highlights))
        : DecorationSet.empty
  }
}

function handleStylingClick(
  view: EditorView,
  event: MouseEvent,
  settings: ComposerMarkdownSettings | undefined
): boolean {
  const target = event.target instanceof Element ? event.target : null
  const index = stylingKey.getState(view.state)?.index
  if (!target || !index || event.button !== 0) {
    return false
  }
  const language = target.closest<HTMLElement>('[data-nc-md-language]')
  if (language && view.editable) {
    event.preventDefault()
    settings?.onPickLanguage?.({
      anchor: language.getBoundingClientRect(),
      line: Number(language.dataset.ncMdCodeLine),
      language: language.dataset.ncMdLanguage ?? ''
    })
    return true
  }
  const task = target.closest<HTMLElement>('[data-nc-md-task]')
  if (task && view.editable) {
    event.preventDefault()
    const box = Number(task.dataset.ncMdTask) + 1
    const checked = index.text[box] !== ' '
    view.dispatch(
      view.state.tr.insertText(checked ? ' ' : 'x', index.position(box), index.position(box + 1))
    )
    return true
  }
  return false
}
