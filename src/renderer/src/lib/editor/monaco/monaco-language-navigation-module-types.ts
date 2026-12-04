declare module 'monaco-editor/esm/vs/editor/browser/services/codeEditorService.js' {
  export const ICodeEditorService: unknown
}

declare module 'monaco-editor/esm/vs/editor/common/services/resolverService.js' {
  export const ITextModelService: unknown
}

declare module 'monaco-editor/esm/vs/language/typescript/languageFeatures.js' {
  import type { CancellationToken, editor, languages, Position, typescript } from 'monaco-editor'
  type Worker = Awaited<ReturnType<typeof typescript.getTypeScriptWorker>>
  export class LibFiles {
    constructor(worker: Worker)
  }
  export class DefinitionAdapter {
    constructor(files: LibFiles, worker: Worker)
    provideDefinition(
      model: editor.ITextModel,
      position: Position,
      token: CancellationToken
    ): Promise<languages.Location[] | undefined>
  }
  export class ReferenceAdapter {
    constructor(files: LibFiles, worker: Worker)
    provideReferences: languages.ReferenceProvider['provideReferences']
  }
}
