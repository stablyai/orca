import { initialize } from 'monaco-editor/esm/vs/common/initialize.js'
import { TypeScriptWorker } from 'monaco-editor/esm/vs/language/typescript/tsWorker.js'

type JsxSearchNode = {
  pos: number
  end: number
  openingElement?: { end: number }
  openingFragment?: { end: number }
  forEachChild(visit: (child: JsxSearchNode) => true | undefined): true | undefined
}

// TS also offers a closer for a `>` typed in the text of an unclosed element.
function endsOpeningTag(node: JsxSearchNode, position: number): true | undefined {
  if (node.openingElement?.end === position || node.openingFragment?.end === position) {
    return true
  }
  return node.forEachChild((child) =>
    child.pos < position && position <= child.end ? endsOpeningTag(child, position) : undefined
  )
}

// Monaco's TS worker does not expose the JSX tag closing that VS Code uses.
class TagClosingTypeScriptWorker extends TypeScriptWorker {
  async getJsxClosingTagAtPosition(fileName: string, position: number) {
    const source = this._languageService.getProgram()?.getSourceFile(fileName)
    return source && endsOpeningTag(source, position)
      ? this._languageService.getJsxClosingTagAtPosition(fileName, position)
      : undefined
  }
}

type Args = ConstructorParameters<typeof TypeScriptWorker>

// As in Monaco's ts.worker: the first message only starts the worker; createData arrives next.
globalThis.onmessage = () => {
  initialize(
    (context: Args[0], createData: Args[1]) => new TagClosingTypeScriptWorker(context, createData)
  )
}
