// Monaco's JSON worker internals that jsonc-aware-json-worker-class.ts and json-schema-host-boundary.ts extend. Keep this file a script so the declarations stay ambient.
declare module 'monaco-editor/esm/vs/language/json/jsonWorker.js' {
  import type { ManifestSchemas } from '@/lib/editor/monaco/json-manifest-schema'
  type JsonSeverityLevel = 'error' | 'warning' | 'ignore'
  type JsonLanguageSettings = {
    orcaManifests?: Record<string, ManifestSchemas>
    validate?: boolean
    comments?: JsonSeverityLevel
    trailingCommas?: JsonSeverityLevel
    schemaValidation?: JsonSeverityLevel
    schemaRequest?: JsonSeverityLevel
    schemas?: { uri: string; fileMatch?: string[]; schema?: unknown }[]
  }
  type JsonTextDocument = { readonly uri: string }
  type JsonDiagnostic = { code?: number | string; severity?: number; message?: string }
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

declare module 'monaco-editor/esm/external/vscode-json-languageservice/lib/esm/services/jsonSchemaService.js' {
  import type { ManifestDocument } from '@/lib/editor/monaco/json-manifest-schema'
  export class JSONSchemaService {
    getSchemaFromProperty(resource: string, document: ManifestDocument): string | undefined
    loadSchema(url: string): PromiseLike<{ schema: unknown; errors: string[] }>
  }
}

declare module 'monaco-editor/esm/vs/common/initialize.js' {
  import type { TypeScriptWorker } from 'monaco-editor/esm/vs/language/typescript/tsWorker.js'
  import type {
    JsonWorkerContext,
    JsonWorkerCreateData
  } from 'monaco-editor/esm/vs/language/json/jsonWorker.js'
  export function initialize(
    callback: (ctx: JsonWorkerContext, createData: JsonWorkerCreateData) => object
  ): void
  export function initialize(
    callback: (
      context: ConstructorParameters<typeof TypeScriptWorker>[0],
      createData: ConstructorParameters<typeof TypeScriptWorker>[1]
    ) => object
  ): void
}
