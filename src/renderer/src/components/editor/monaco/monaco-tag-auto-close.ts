import { typescript, type editor, type IDisposable } from 'monaco-editor'
import { MAX_PARSE_BYTES } from '@/lib/editor/navigation/tree-sitter-runtime'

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
  return service.doTagComplete(document, null, service.parseHTMLDocument(document))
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

function tagEngineFor(model: editor.ITextModel, offset: number): Promise<string | null> | null {
  switch (model.getLanguageId()) {
    case 'html':
      return closeHtmlTag(model.getValue(), offset)
    case 'typescript':
    case 'javascript':
      return closeJsxTag(model, offset)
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
    if (!model || model.getValueLength() > MAX_PARSE_BYTES) {
      return
    }
    const offset = change.rangeOffset + 1
    const versionId = model.getVersionId()
    void tagEngineFor(model, offset)?.then((snippet) => {
      // Drop the completion if the user has typed or moved on while parsing.
      const position = editorInstance.getPosition()
      if (
        !snippet ||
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
      editorInstance.executeEdits('tag-auto-close', [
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
      editorInstance.setPosition(
        snippet.startsWith('$0') ? position : model.getPositionAt(offset + text.length)
      )
      editorInstance.pushUndoStop()
    })
  })
}
