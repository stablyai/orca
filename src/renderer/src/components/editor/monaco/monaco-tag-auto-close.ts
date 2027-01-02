import { typescript, type editor, type IDisposable } from 'monaco-editor'
import { isProgrammaticContentSyncInFlight } from '@/components/editor/model-lifetime/buffer-text/monaco-programmatic-sync'
import { MAX_PARSE_BYTES } from '@/lib/editor/navigation/tree-sitter-runtime'

// The HTML engine parses on the renderer thread, so it gets a lower cap than the TS worker.
const MAX_HTML_PARSE_LENGTH = 128 * 1024

type HtmlNode = { tag?: string; endTagStart?: number; parent?: HtmlNode }

type TagClosingWorker = {
  getJsxClosingTagAtPosition(
    fileName: string,
    position: number
  ): Promise<{ newText: string } | undefined>
}

// The same two engines VS Code closes tags with, both already bundled by Monaco.
async function closeHtmlTag(text: string, offset: number): Promise<string | null> {
  const { getLanguageService } =
    await import('monaco-editor/esm/external/vscode-html-languageservice/lib/esm/htmlLanguageService.js')
  const service = getLanguageService()
  const document = { languageId: 'html', getText: () => text, offsetAt: () => offset }
  const htmlDocument = service.parseHTMLDocument(document)
  const snippet = service.doTagComplete(document, null, htmlDocument)
  // The engine also completes tags that already have their closer.
  if (!snippet || (text[offset - 1] === '/' && text.startsWith(`</${snippet}`, offset))) {
    return null
  }
  return text[offset - 1] === '>' && hasOwnCloser(htmlDocument.findNodeBefore(offset))
    ? null
    : snippet
}

// A closer matched to this element may belong to an unclosed same-named ancestor.
function hasOwnCloser(node: HtmlNode): boolean {
  if (node.endTagStart === undefined) {
    return false
  }
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.tag === node.tag && parent.endTagStart === undefined) {
      return false
    }
  }
  return true
}

async function closeJsxTag(model: editor.ITextModel, offset: number): Promise<string | null> {
  const getWorker =
    model.getLanguageId() === 'typescript'
      ? await typescript.getTypeScriptWorker()
      : await typescript.getJavaScriptWorker()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tag-closing-ts.worker adds this method, which Monaco's worker type does not list.
  const worker = (await getWorker(model.uri)) as unknown as TagClosingWorker
  const result = await worker.getJsxClosingTagAtPosition(model.uri.toString(), offset)
  // `$0` marks where the cursor stays, as in the HTML engine's result.
  return result ? `$0${result.newText}` : null
}

function tagEngineFor(
  model: editor.ITextModel,
  offset: number,
  typed: string
): Promise<string | null> | null {
  switch (model.getLanguageId()) {
    case 'html': {
      if (model.getValueLength() > MAX_HTML_PARSE_LENGTH) {
        return null
      }
      const text = model.getValue()
      return typed === '/' && text[offset - 2] !== '<' ? null : closeHtmlTag(text, offset)
    }
    case 'typescript':
    case 'javascript':
      // `/` is ordinary JSX text (`https://`), so only `>` closes there.
      return typed === '>' ? closeJsxTag(model, offset) : null
    default:
      return null
  }
}

export function installMonacoTagAutoClose(
  editorInstance: editor.IStandaloneCodeEditor,
  isReadOnly: () => boolean
): IDisposable {
  return editorInstance.onDidChangeModelContent((event) => {
    const change = event.changes[0]
    if (
      event.changes.length !== 1 ||
      event.isUndoing ||
      event.isRedoing ||
      event.isFlush ||
      (change.text !== '>' && change.text !== '/') ||
      isReadOnly() ||
      !editorInstance.hasTextFocus()
    ) {
      return
    }
    const model = editorInstance.getModel()
    if (
      !model ||
      model.getValueLength() > MAX_PARSE_BYTES ||
      // External file changes arrive as edits too; completing them would dirty the tab.
      isProgrammaticContentSyncInFlight(model.uri.toString())
    ) {
      return
    }
    const offset = change.rangeOffset + 1
    const versionId = model.getVersionId()
    void tagEngineFor(model, offset, change.text)?.then((snippet) => {
      // Drop the completion if the user has typed or moved on while parsing.
      const position = editorInstance.getPosition()
      if (
        !snippet ||
        isReadOnly() ||
        model.isDisposed() ||
        editorInstance.getModel() !== model ||
        model.getVersionId() !== versionId ||
        !position ||
        model.getOffsetAt(position) !== offset
      ) {
        return
      }
      const text = snippet.replace('$0', '')
      editorInstance.pushUndoStop()
      const applied = editorInstance.executeEdits('tag-auto-close', [
        {
          range: {
            startLineNumber: position.lineNumber,
            startColumn: position.column,
            endLineNumber: position.lineNumber,
            endColumn: position.column
          },
          text
        }
      ])
      // A `>` closer leaves the cursor between the tags; a `</` name moves it past the tag.
      if (applied) {
        editorInstance.setPosition(
          snippet.startsWith('$0') ? position : model.getPositionAt(offset + text.length)
        )
      }
      editorInstance.pushUndoStop()
    })
  })
}
