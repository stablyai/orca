import { initialize } from 'monaco-editor/esm/vs/common/initialize.js'
import { TypeScriptWorker } from 'monaco-editor/esm/vs/language/typescript/tsWorker.js'

// Monaco's TS worker does not expose the JSX tag closing that VS Code uses.
class TagClosingTypeScriptWorker extends TypeScriptWorker {
  async getJsxClosingTagAtPosition(fileName: string, position: number) {
    return this._languageService.getJsxClosingTagAtPosition(fileName, position)
  }
}

type Args = ConstructorParameters<typeof TypeScriptWorker>

// As in Monaco's ts.worker: the first message only starts the worker; createData arrives next.
globalThis.onmessage = () => {
  initialize(
    (context: Args[0], createData: Args[1]) => new TagClosingTypeScriptWorker(context, createData)
  )
}
