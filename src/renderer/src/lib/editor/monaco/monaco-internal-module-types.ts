// Monaco internals Orca imports by path. Keep this file a script so the declarations stay ambient.
declare module 'monaco-editor/esm/nls.messages.*.js'

declare module 'monaco-editor/esm/vs/basic-languages/python/python.js' {
  import type { languages } from 'monaco-editor'
  export const conf: languages.LanguageConfiguration
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/markdown/markdown.js' {
  import type { languages } from 'monaco-editor'
  export const conf: languages.LanguageConfiguration
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/cpp/cpp.js' {
  import type { languages } from 'monaco-editor'
  export const conf: languages.LanguageConfiguration
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/csharp/csharp.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/hcl/hcl.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/julia/julia.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/kotlin/kotlin.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/ruby/ruby.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/php/php.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/rust/rust.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/scala/scala.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/shell/shell.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/sql/sql.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/css/css.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/less/less.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/scss/scss.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/swift/swift.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

declare module 'monaco-editor/esm/vs/basic-languages/yaml/yaml.js' {
  import type { languages } from 'monaco-editor'
  export const language: languages.IMonarchLanguage
}

// Monaco contributions lack public types; declare only Orca’s paste-override surface.
declare module 'monaco-editor/esm/vs/editor/contrib/clipboard/browser/clipboard.js' {
  type PasteImplementation = () => boolean | Promise<unknown>
  export const PasteAction:
    | {
        addImplementation: (
          priority: number,
          name: string,
          implementation: PasteImplementation
        ) => { dispose: () => void }
      }
    | undefined
}

declare module 'monaco-editor/esm/vs/editor/browser/controller/editContext/clipboardUtils.js' {
  export const InMemoryClipboardMetadataManager: {
    INSTANCE: {
      get: (pastedText: string) => {
        isFromEmptySelection?: boolean
        multicursorText?: string[] | null
        mode?: string | null
      } | null
    }
  }
}

// The same class the public `monaco.Uri` re-exports, reachable without loading the editor bundle.
declare module 'monaco-editor/esm/vs/base/common/uri.js' {
  export { Uri as URI } from 'monaco-editor'
}

// The same enum objects and class the public `monaco.editor.*` / `monaco.Range` re-export, reachable
// without evaluating the editor bundle (which bakes its NLS labels on first evaluation).
declare module 'monaco-editor/esm/vs/editor/common/standalone/standaloneEnums.js' {
  import type { editor } from 'monaco-editor'
  export const EditorOption: typeof editor.EditorOption
  export const MouseTargetType: typeof editor.MouseTargetType
}

declare module 'monaco-editor/esm/vs/editor/common/core/range.js' {
  export { Range } from 'monaco-editor'
}

declare module 'monaco-editor/esm/vs/base/common/async.js' {
  export class Delayer<T = unknown> {
    constructor(defaultDelay: number)
    trigger(task: () => T | Promise<T>, delay?: number): Promise<T | undefined>
    cancel(): void
    dispose(): void
  }
}

declare module 'monaco-editor/esm/vs/base/common/lifecycle.js' {
  type Disposable = {
    dispose(): void
  }

  export class DisposableStore {
    add<T extends Disposable>(disposable: T): T
    clear(): void
    dispose(): void
  }
}

// Only the gutter-disposal patch test constructs this directly (config/patches/monaco-editor@0.55.1.patch).
declare module 'monaco-editor/esm/vs/editor/browser/widget/diffEditor/utils/editorGutter.js' {
  type GutterEvent = (listener: () => void) => { dispose(): void }
  type GutterRange = {
    startLineNumber: number
    endLineNumberExclusive: number
    intersect(other: unknown): unknown
  }
  export class EditorGutter {
    constructor(
      editor: {
        onDidScrollChange: GutterEvent
        onDidChangeModel: GutterEvent
        onDidChangeViewZones: GutterEvent
        onDidContentSizeChange: GutterEvent
        getScrollTop(): number
        hasModel(): boolean
        getModel(): { getLineCount(): number }
        getVisibleRanges(): { startLineNumber: number; endLineNumber: number }[]
        getTopForLineNumber(line: number, includeViewZones?: boolean): number
        getBottomForLineNumber(line: number, includeViewZones?: boolean): number
      },
      domNode: HTMLElement,
      itemProvider: {
        getIntersectingGutterItems(
          range: unknown,
          reader: unknown
        ): { id: string; range: GutterRange }[]
        createView(
          item: unknown,
          target: HTMLElement
        ): { layout(...args: unknown[]): void; dispose(): void }
      }
    )
    dispose(): void
  }
}

declare module 'monaco-editor/esm/vs/editor/contrib/gotoSymbol/browser/peek/referencesWidget.js' {
  export class ReferenceWidget {}
}

declare module 'monaco-editor/esm/vs/editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js' {
  type Lines = { startLineNumber: number; endLineNumberExclusive: number }
  export class DefaultLinesDiffComputer {
    computeDiff(
      original: string[],
      modified: string[],
      options: {
        ignoreTrimWhitespace: boolean
        computeMoves: boolean
        maxComputationTimeMs: number
      }
    ): { changes: { original: Lines; modified: Lines }[]; hitTimeout: boolean }
  }
}

declare module 'monaco-editor/esm/vs/editor/common/core/wordHelper.js' {
  export const USUAL_WORD_SEPARATORS: string
}

declare module 'monaco-editor/esm/vs/editor/common/model/textModelSearch.js' {
  export class SearchParams {
    constructor(text: string, regex: boolean, matchCase: boolean, separators: string | null)
    parseSearchRequest(): { regex: RegExp; wordSeparators: unknown } | null
  }
  export class Searcher {
    constructor(separators: unknown, regex: RegExp)
    reset(index: number): void
    next(text: string): RegExpExecArray | null
  }
}

declare module 'monaco-editor/esm/vs/base/common/strings.js' {
  export function isFullWidthCharacter(charCode: number): boolean
}
