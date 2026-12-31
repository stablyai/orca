// Keep these Monaco worker/snippet test declarations ambient by leaving this file a script.
declare module 'monaco-editor/esm/vs/language/typescript/tsWorker.js' {
  import type { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
  export class TypeScriptWorker {
    constructor(
      context: { getMirrorModels(): { uri: URI; version: number; getValue(): string }[] },
      createData: {
        compilerOptions: Record<string, unknown>
        extraLibs: Record<string, unknown>
        inlayHintsOptions: Record<string, unknown>
      }
    )
    getScriptKind(fileName: string): number
    getQuickInfoAtPosition(
      fileName: string,
      position: number
    ): Promise<{ displayParts?: readonly { text: string }[] } | undefined>
    getDefinitionAtPosition(
      fileName: string,
      position: number
    ): Promise<readonly { fileName: string }[] | undefined>
  }
}

declare module 'monaco-editor/esm/vs/language/typescript/lib/typescriptServices.js' {
  export const ScriptKind: { readonly TSX: number }
}

declare module 'monaco-editor/esm/vs/editor/contrib/snippet/browser/snippetVariables.js' {
  export class ModelBasedVariableResolver {
    constructor(labelService: unknown, model: unknown)
    resolve(variable: { name: string }): string | undefined
  }
}

declare module 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js' {
  export const StandaloneServices: { get(serviceId: unknown): unknown }
}

declare module 'monaco-editor/esm/vs/platform/label/common/label.js' {
  export const ILabelService: unknown
}

declare module 'monaco-editor/esm/vs/editor/common/core/wordHelper.js' {
  export function getWordAtText(
    column: number,
    wordDefinition: RegExp,
    text: string,
    textOffset: number
  ): { word: string } | null
}

declare module 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchCompile.js' {
  export function compile(languageId: string, language: unknown): unknown
}

declare module 'monaco-editor/esm/vs/editor/standalone/common/monarch/monarchLexer.js' {
  export class MonarchTokenizer {
    constructor(
      languageService: unknown,
      themeService: unknown,
      languageId: string,
      lexer: unknown,
      configurationService: unknown
    )
    getInitialState(): unknown
    tokenize(
      line: string,
      hasEOL: boolean,
      state: unknown
    ): { tokens: { type: string }[]; endState: unknown }
  }
}
