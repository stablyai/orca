import type { LanguageRegistration } from 'shiki/core'

export type CustomHighlightLanguage = {
  /** Grammar name to tokenize with, which may differ from the fence label. */
  id: string
  load: () => Promise<readonly LanguageRegistration[]>
}

// Why: Shiki bundles no ArkTS grammar; it includes source.ts, so both registrations must load.
const CUSTOM_LANGUAGES = new Map<string, CustomHighlightLanguage>([
  [
    'ets',
    {
      id: 'ets',
      load: async () => {
        const [{ default: typescriptGrammars }, { default: grammar }] = await Promise.all([
          import('shiki/langs/typescript.mjs'),
          import('../monaco-languages/textmate-grammars/ets.tmLanguage.json')
        ])
        return [
          ...typescriptGrammars,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: TextMate injects the $self/$base repository entries a registration's type requires; the same JSON is tokenized by the editor.
          { ...grammar, name: 'ets' } as unknown as LanguageRegistration
        ]
      }
    }
  ]
])

const LANGUAGE_ALIASES = new Map([
  ['arkts', 'ets'],
  // HarmonyOS HML pages use HTML-like markup, which the HTML grammar covers.
  ['hml', 'html']
])

export function resolveHighlightLanguageKey(language: string): string {
  const key = language.trim().toLowerCase()
  return LANGUAGE_ALIASES.get(key) ?? key
}

export function customHighlightLanguage(key: string): CustomHighlightLanguage | undefined {
  return CUSTOM_LANGUAGES.get(key)
}
