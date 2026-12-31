import type * as Monaco from 'monaco-editor'
import { conf as markdownConf } from 'monaco-editor/esm/vs/basic-languages/markdown/markdown.js'
import {
  buildMarkdownHeadingSections,
  type MarkdownHeadingSection
} from './markdown-heading-outline'

type MonacoModule = Pick<typeof Monaco, 'languages' | 'editor'>

const MARKDOWN_LANGUAGE_ID = 'markdown'
// Not Monaco's own 'mdx': its lazy configuration would replace ours.
export const MDX_LANGUAGE_ID = 'markdown-mdx'
const MARKDOWN_GRAMMARS = [
  [MARKDOWN_LANGUAGE_ID, 'markdown'],
  [MDX_LANGUAGE_ID, 'mdx']
] as const
export const MARKDOWN_LANGUAGE_IDS = MARKDOWN_GRAMMARS.map(([languageId]) => languageId)

/** MDX edits like Markdown, but its parser rejects `<!-- -->` comments. */
export function markdownModelLanguage(language: string, filePath: string): string {
  return language === MARKDOWN_LANGUAGE_ID && /\.mdx$/i.test(filePath) ? MDX_LANGUAGE_ID : language
}

function toDocumentSymbol(
  monaco: MonacoModule,
  model: Monaco.editor.ITextModel,
  section: MarkdownHeadingSection
): Monaco.languages.DocumentSymbol {
  return {
    name: section.title || '#'.repeat(section.level),
    detail: '',
    kind: monaco.languages.SymbolKind.String,
    tags: [],
    range: {
      startLineNumber: section.startLine,
      startColumn: 1,
      endLineNumber: section.endLine,
      endColumn: model.getLineMaxColumn(section.endLine)
    },
    selectionRange: {
      startLineNumber: section.startLine,
      startColumn: 1,
      endLineNumber: section.headingEndLine,
      endColumn: model.getLineMaxColumn(section.headingEndLine)
    },
    children: section.children.map((child) => toDocumentSymbol(monaco, model, child))
  }
}

/** VS Code's markdown editing: @pierre/highlights colors, no bracket-pair colors, and a heading outline for sticky scroll. */
export function registerMarkdownLanguage(monaco: MonacoModule): void {
  // Why: Monaco merges configurations per field, so this keeps the built-in markdown config and drops only bracket colors.
  monaco.languages.setLanguageConfiguration(MARKDOWN_LANGUAGE_ID, { colorizedBracketPairs: [] })
  monaco.languages.register({ id: MDX_LANGUAGE_ID })
  monaco.languages.setLanguageConfiguration(MDX_LANGUAGE_ID, {
    ...markdownConf,
    comments: { blockComment: ['{/*', '*/}'] },
    colorizedBracketPairs: []
  })

  for (const [languageId, grammar] of MARKDOWN_GRAMMARS) {
    monaco.languages.registerTokensProviderFactory(languageId, {
      // Monaco caches this result, so a highlighter load failure falls back to the built-in Monarch tokenizer.
      create: () =>
        import('./markdown-pierre-tokens')
          .then(({ createMarkdownTokensProvider }) => createMarkdownTokensProvider(monaco, grammar))
          .catch(async (error: unknown) => {
            console.warn('[markdown] @pierre/highlights failed to load; using Monarch', error)
            const { language } =
              await import('monaco-editor/esm/vs/basic-languages/markdown/markdown.js')
            return language
          })
    })
  }

  monaco.languages.registerDocumentSymbolProvider(MARKDOWN_LANGUAGE_IDS, {
    displayName: 'Markdown headings',
    provideDocumentSymbols: (model) =>
      buildMarkdownHeadingSections(model.getLinesContent()).map((section) =>
        toDocumentSymbol(monaco, model, section)
      )
  })
}
