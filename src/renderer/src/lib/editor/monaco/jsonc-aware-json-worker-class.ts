import { JSONWorker } from 'monaco-editor/esm/vs/language/json/jsonWorker.js'

// VS Code's JSON-with-comments files: the .jsonc extension and TypeScript's tsconfig/jsconfig family.
const JSONC_MODEL_URI = /(?:\.jsonc|\/[jt]sconfig(?:[.-][^/]*)?\.json)$/i

/** Monaco applies one JSON diagnostics setting to every model; JSONC models get VS Code's JSONC severities. */
export class JsoncAwareJSONWorker extends JSONWorker {
  override async doValidation(
    uri: string
  ): Promise<{ code?: number | string; severity?: number }[]> {
    if (!JSONC_MODEL_URI.test(uri)) {
      return super.doValidation(uri)
    }
    const document = this._getTextDocument(uri)
    if (!document) {
      return []
    }
    const jsonDocument = this._languageService.parseJSONDocument(document)
    return this._languageService.doValidation(document, jsonDocument, {
      ...this._languageSettings,
      comments: 'ignore',
      trailingCommas: 'warning'
    })
  }
}
