import type * as Monaco from 'monaco-editor'

// Monaco's default word, plus the ? or ! that ends a Ruby method name (`x!=y` still compares `x`).
export const RUBY_WORD_PATTERN =
  /(-?\d*\.\d\w*)|([^`~!@#$%^&*()\-=+[{\]}\\|;:'",.<>/?\s]+(?:[?!](?!=))?)/g

export function registerRubyLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  monaco.languages.setLanguageConfiguration('ruby', { wordPattern: RUBY_WORD_PATTERN })
}
