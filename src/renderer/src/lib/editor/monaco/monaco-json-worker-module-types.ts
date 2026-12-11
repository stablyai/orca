// Monaco's JSON worker internals that jsonc-aware-json-worker-class.ts subclasses. Keep this file a script so the declarations stay ambient.
declare module 'monaco-editor/esm/vs/language/json/jsonWorker.js' {
  type JsonSeverityLevel = 'error' | 'warning' | 'ignore'
  type JsonLanguageSettings = { comments?: JsonSeverityLevel; trailingCommas?: JsonSeverityLevel }
  type JsonTextDocument = { readonly uri: string }
  type JsonDiagnostic = { code?: number | string; severity?: number }
  export type JsonWorkerContext = {
    getMirrorModels(): { uri: { toString(): string }; version: number; getValue(): string }[]
  }
  export type JsonWorkerCreateData = {
    languageId: string
    languageSettings: JsonLanguageSettings
    enableSchemaRequest: boolean
  }
  export class JSONWorker {
    constructor(ctx: JsonWorkerContext, createData: JsonWorkerCreateData)
    protected _languageSettings: JsonLanguageSettings
    protected _languageService: {
      parseJSONDocument(document: JsonTextDocument): unknown
      doValidation(
        document: JsonTextDocument,
        jsonDocument: unknown,
        documentSettings: JsonLanguageSettings
      ): Promise<JsonDiagnostic[]>
    }
    protected _getTextDocument(uri: string): JsonTextDocument | null
    doValidation(uri: string): Promise<JsonDiagnostic[]>
  }
}

declare module 'monaco-editor/esm/vs/common/initialize.js' {
  import type {
    JsonWorkerContext,
    JsonWorkerCreateData
  } from 'monaco-editor/esm/vs/language/json/jsonWorker.js'
  export function initialize(
    callback: (ctx: JsonWorkerContext, createData: JsonWorkerCreateData) => object
  ): void
}
