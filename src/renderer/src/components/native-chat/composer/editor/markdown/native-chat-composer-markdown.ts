import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { DecorationSet, type EditorView } from '@tiptap/pm/view'
import {
  readElementColorScheme,
  subscribeDocumentColorScheme,
  type SyntaxColorScheme
} from '@/lib/syntax-highlighting/syntax-color-scheme'
import { createComposerCodeHighlights } from './native-chat-composer-code-highlights'
import { revealDecorations } from './native-chat-composer-markdown-decorations'
import {
  applyStyling,
  EMPTY_STYLING,
  readStylingMeta,
  type Styling
} from './native-chat-composer-markdown-state'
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
  colorScheme?: SyntaxColorScheme
  onPickLanguage: ((request: ComposerCodeLanguageRequest) => void) | null
}

const stylingKey = new PluginKey<Styling>('nativeChatMarkdownStyling')
const revealKey = new PluginKey<DecorationSet>('nativeChatMarkdownReveal')
// Composer editors outlive the components that show them, so settings live by editor.
const settingsByEditor = new WeakMap<Editor, ComposerMarkdownSettings>()
const refreshByEditor = new WeakMap<Editor, () => void>()

/** Points an editor's Markdown styling at the setting and the mounted composer's language picker. */
export function configureComposerMarkdown(
  editor: Editor,
  settings: ComposerMarkdownSettings
): void {
  const previous = settingsByEditor.get(editor)
  settingsByEditor.set(editor, settings)
  const view = mountedEditorView(editor)
  if (
    view &&
    (stylingKey.getState(view.state)?.enabled !== settings.enabled ||
      previous?.colorScheme !== settings.colorScheme)
  ) {
    refreshByEditor.get(editor)?.()
  }
}

/** Rewrites a code block's language, as typing it after the fence would. The block is found
 *  again by its fence line, so edits made while the picker was open are respected. */
export function setComposerCodeLanguage(
  editor: Editor,
  request: Pick<ComposerCodeLanguageRequest, 'line' | 'language'>,
  language: string
): void {
  const view = mountedEditorView(editor)
  const styling = view && stylingKey.getState(view.state)
  // A block that moved or changed since the picker opened is left alone.
  const block = styling?.syntax?.code.find(
    (code) => code.open === request.line && code.language === request.language
  )
  if (view?.editable && !view.composing && styling?.index && block) {
    const { index } = styling
    const info = index.text.slice(block.info.from, block.info.to)
    const tag = /\S+/.exec(info)
    const from = block.info.from + (tag?.index ?? info.length)
    const to = from + (tag?.[0].length ?? 0)
    // Without an explicit plain-text tag, the next attribute would become the language.
    const value = !language && index.text.slice(to, block.info.to).trim() ? 'text' : language
    view.dispatch(view.state.tr.insertText(value, index.position(from), index.position(to)))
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
    const languageHover = createLanguageHover()
    let refreshQueued = false
    // A redraw due mid-composition waits for it to end, so the preedit keeps its layout.
    let refreshAfterComposition = false
    const scheduleRefresh = (): void => {
      if (!refreshQueued) {
        refreshQueued = true
        queueMicrotask(() => {
          refreshQueued = false
          if (view?.composing) {
            refreshAfterComposition = true
          } else if (view && !view.isDestroyed) {
            view.dispatch(view.state.tr.setMeta(stylingKey, true))
          }
        })
      }
    }
    const highlights = createComposerCodeHighlights(
      scheduleRefresh,
      () => settings()?.colorScheme ?? readElementColorScheme(view?.dom ?? null)
    )
    const setFocused = (target: EditorView, focused: boolean): boolean => {
      // Mid-composition focus waits for compositionend's redraw, which reconciles it.
      if (!target.composing && stylingKey.getState(target.state)?.focused !== focused) {
        target.dispatch(target.state.tr.setMeta(stylingKey, { focused }))
      }
      return false
    }
    return [
      new Plugin<Styling>({
        key: stylingKey,
        state: {
          init: () => EMPTY_STYLING,
          apply: (tr, previous, _old, state) =>
            applyStyling(
              tr,
              previous,
              readStylingMeta(tr.getMeta(stylingKey)),
              state,
              view?.composing ? previous.enabled : settings()?.enabled === true,
              highlights
            )
        },
        view: (editorView) => {
          view = editorView
          refreshByEditor.set(editor, scheduleRefresh)
          const resolveScheme = (): SyntaxColorScheme =>
            settings()?.colorScheme ?? readElementColorScheme(editorView.dom)
          let lastScheme = resolveScheme()
          const onSchemeChange = (): void => {
            const next = resolveScheme()
            if (next !== lastScheme) {
              lastScheme = next
              scheduleRefresh()
            }
          }
          const unsubscribeDocumentScheme = subscribeDocumentColorScheme(onSchemeChange)
          // A composer shown again picks up any redraw its hidden time skipped.
          scheduleRefresh()
          return {
            // A composer switching drafts swaps in fresh plugin state, unstyled and unfocused.
            update: (current, previous) => {
              if (current.state.doc !== previous.doc) {
                languageHover.clear()
              }
              const styling = stylingKey.getState(current.state)
              if (
                styling &&
                (styling.enabled !== (settings()?.enabled === true) ||
                  styling.focused !== current.hasFocus())
              ) {
                queueMicrotask(() => {
                  if (!current.isDestroyed && !current.composing) {
                    current.dispatch(
                      current.state.tr.setMeta(stylingKey, { focused: current.hasFocus() })
                    )
                  }
                })
              }
            },
            destroy: () => {
              languageHover.clear()
              refreshByEditor.delete(editor)
              unsubscribeDocumentScheme()
              view = null
              highlights.keep(new Set())
            }
          }
        },
        props: {
          decorations: (state) => stylingKey.getState(state)?.styles,
          handleDOMEvents: {
            focus: (target) => setFocused(target, true),
            blur: (target) => {
              languageHover.clear()
              return setFocused(target, false)
            },
            pointerover: languageHover.enter,
            pointerleave: (_, event) => {
              if (event.pointerType !== 'touch') {
                languageHover.clear()
              }
            },
            scroll: languageHover.position,
            mousedown: (target, event) => handleStylingClick(target, event, settings()),
            // Styling held still through the composition; redraw it for the committed text.
            compositionend: (target) => {
              // A composition started right after this one keeps its layout until it ends too.
              setTimeout(() => {
                if (!target.isDestroyed && !target.composing) {
                  target.dispatch(
                    target.state.tr.setMeta(stylingKey, refreshAfterComposition || 'edited')
                  )
                  refreshAfterComposition = false
                }
              })
              return false
            }
          }
        }
      }),
      new Plugin<DecorationSet>({
        key: revealKey,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, previous, _old, state) => {
            if (tr.getMeta('composition') !== undefined) {
              return previous.map(tr.mapping, tr.doc)
            }
            if (!tr.docChanged && !tr.selectionSet && tr.getMeta(stylingKey) === undefined) {
              return previous
            }
            const { index, syntax, focused } = stylingKey.getState(state)!
            if (!index || !syntax || !focused) {
              return DecorationSet.empty
            }
            const caret = {
              from: index.offset(state.selection.from),
              to: index.offset(state.selection.to)
            }
            return DecorationSet.create(state.doc, revealDecorations(index, syntax, caret))
          }
        },
        props: { decorations: (state) => revealKey.getState(state) }
      })
    ]
  }
})

type HoveredCodeBlock = {
  first: Element
  last: Element
  button: HTMLElement
  resize: ResizeObserver
}

// Each line is a sibling paragraph. Only the opening line owns the non-editable widget.
function createLanguageHover() {
  let hovered: HoveredCodeBlock | null = null
  const clear = (): void => {
    if (!hovered) {
      return
    }
    const { button, resize } = hovered
    resize.disconnect()
    button.removeAttribute('data-hovered')
    button.removeAttribute('data-compact')
    button.style.removeProperty('top')
    hovered = null
  }
  const position = (view: EditorView): void => {
    if (!hovered) {
      return
    }
    const top = languageButtonTop(view.dom, hovered)
    if (top === null) {
      clear()
      return
    }
    hovered.button.style.top = `${top}px`
  }
  const enter = (view: EditorView, event: PointerEvent): void => {
    const line = event.target instanceof Element ? event.target.closest('.nc-md-code-line') : null
    let first = line
    while (first && !first.classList.contains('nc-md-code-first')) {
      first = first.previousElementSibling
    }
    const button = first?.querySelector<HTMLElement>('[data-nc-md-language]')
    if (!first || !button || !view.editable || (event.buttons && event.pointerType !== 'touch')) {
      clear()
    } else if (button !== hovered?.button) {
      clear()
      let last = line
      while (last && !last.classList.contains('nc-md-code-last')) {
        last = last.nextElementSibling
      }
      if (!last) {
        return
      }
      const resize = new ResizeObserver(() => position(view))
      hovered = { first, last, button, resize }
      resize.observe(view.dom)
      button.setAttribute('data-hovered', '')
      position(view)
    }
  }
  return { enter, clear, position }
}

function languageButtonTop(
  editor: HTMLElement,
  { first, last, button }: HoveredCodeBlock
): number | null {
  const viewport = editor.getBoundingClientRect()
  const top = first.getBoundingClientRect().top + first.clientTop
  const bottom = last.getBoundingClientRect().bottom
  // A touch can scroll the entire block away without another pointer event.
  if (bottom <= viewport.top || top >= viewport.bottom) {
    return null
  }
  // A scrolled block can have code all the way to the edge. Keep just the chevron in the padding.
  button.toggleAttribute('data-compact', top < viewport.top)
  if (top < viewport.top) {
    return Math.min(viewport.top + 2, bottom - button.offsetHeight) - top
  }
  const box = button.getBoundingClientRect()
  const fits = (line: Element): boolean => {
    const range = line.ownerDocument.createRange()
    range.selectNodeContents(line)
    if (line === first) {
      range.setEndBefore(button)
    }
    const text = range.getBoundingClientRect()
    return text.right + 4 <= box.left || text.left >= box.right + 4
  }
  const previous = first.previousElementSibling
  // Rest on the top border if there's room above it, otherwise tuck inside the frame.
  const raised = Number.parseFloat(getComputedStyle(first).paddingTop) - box.height
  if (
    previous &&
    !previous.matches('.nc-md-code-last') &&
    top + raised >= viewport.top &&
    fits(previous)
  ) {
    return raised
  }
  if (fits(first)) {
    return 0
  }
  // Prefer the empty end of the closing fence to covering a long filename.
  if (bottom <= viewport.bottom && fits(last)) {
    return bottom - top - box.height - 2
  }
  button.setAttribute('data-compact', '')
  return 0
}

function handleStylingClick(
  view: EditorView,
  event: MouseEvent,
  settings: ComposerMarkdownSettings | undefined
): boolean {
  const target = event.target instanceof Element ? event.target : null
  const index = stylingKey.getState(view.state)?.index
  // Mid-composition the drawn boxes and fences may not match the text yet.
  if (!target || !index || event.button !== 0 || view.composing) {
    return false
  }
  // Read from where the click landed: mapped decorations keep no offsets that could go stale.
  const offset = (element: Element): number => index.offset(view.posAtDOM(element, 0))
  const language = target.closest<HTMLElement>('[data-nc-md-language]')
  if (language && view.editable) {
    event.preventDefault()
    settings?.onPickLanguage?.({
      anchor: language.getBoundingClientRect(),
      line: index.line(offset(language)),
      language: language.dataset.ncMdLanguage ?? ''
    })
    return true
  }
  // A revealed box is raw text being edited, not a checkbox.
  const box = target.closest('.nc-md-task:not(.nc-md-revealed)')
  const at = box && offset(box)
  const task =
    at !== null && stylingKey.getState(view.state)?.syntax?.tasks.find((item) => item.from === at)
  if (task && view.editable) {
    event.preventDefault()
    view.dispatch(
      view.state.tr.insertText(
        task.checked ? ' ' : 'x',
        index.position(task.from + 1),
        index.position(task.from + 2)
      )
    )
    return true
  }
  return false
}
