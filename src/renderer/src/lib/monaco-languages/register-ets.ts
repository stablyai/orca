import type * as Monaco from 'monaco-editor'
import type { LanguageRegistration } from 'shiki/core'
import { registerTextMateLanguage } from './textmate-language-registration'

type MonacoModule = typeof Monaco

export const ETS_LANGUAGE_ID = 'ets'

export const etsLanguageConfiguration: Monaco.languages.LanguageConfiguration = {
  comments: {
    lineComment: '//',
    blockComment: ['/*', '*/']
  },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')']
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
    { open: '`', close: '`' }
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
    { open: '`', close: '`' }
  ]
}

export async function loadEtsTextMateGrammar(): Promise<LanguageRegistration> {
  // Why: the ArkTS grammar includes source.ts, and the provider loads only the registration it returns.
  const [{ default: typescriptGrammars }, grammarModule, { loadEditorCore }] = await Promise.all([
    import('shiki/langs/typescript.mjs'),
    import('./textmate-grammars/ets.tmLanguage.json'),
    import('./textmate-token-provider')
  ])
  const editorCore = await loadEditorCore()
  await editorCore.core.loadLanguage(...typescriptGrammars)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: TextMate injects the $self/$base repository entries a registration's type requires; the vendored JSON is validated by tokenization.
  const grammar = grammarModule.default as unknown as LanguageRegistration
  return { ...grammar, name: ETS_LANGUAGE_ID }
}

export function registerEtsLanguage(monaco: MonacoModule): void {
  registerTextMateLanguage(monaco, {
    language: {
      id: ETS_LANGUAGE_ID,
      extensions: ['.ets', '.d.ets'],
      aliases: ['ArkTS', 'arkts', 'ets']
    },
    configuration: etsLanguageConfiguration,
    loadGrammar: loadEtsTextMateGrammar
  })
}
