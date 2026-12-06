import type * as Monaco from 'monaco-editor'
import type { LanguageRegistration } from 'shiki/core'
import { registerTextMateLanguage } from './textmate-language-registration'

type MonacoModule = typeof Monaco

export const ODIN_LANGUAGE_ID = 'odin'

export const odinLanguageConfiguration: Monaco.languages.LanguageConfiguration = {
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
    { open: '"', close: '"', notIn: ['string', 'comment'] },
    { open: "'", close: "'", notIn: ['string', 'comment'] }
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: "'", close: "'" }
  ]
}

function mapOdinTokenScope(scope: string): string | undefined {
  if (scope.startsWith('constant.numeric.')) {
    return 'number.odin'
  }
  if (scope.startsWith('constant.character.escape.')) {
    return 'string.escape.odin'
  }
  if (scope.startsWith('storage.type.')) {
    return 'type.odin'
  }
  if (scope.startsWith('storage.')) {
    return 'keyword.odin'
  }
  if (scope.startsWith('support.type.')) {
    return 'type.odin'
  }
  if (scope.startsWith('support.function.')) {
    return 'variable.odin'
  }
  if (scope.startsWith('entity.')) {
    return 'type.odin'
  }
  // Roots Monaco's stock themes style on their own.
  if (/^(?:comment|string|keyword|variable|number|constant|invalid)\./.test(scope)) {
    return scope
  }
  return undefined
}

// Why: stock Monaco themes style none of the grammar's storage/entity/support scopes.
function mapOdinTokenScopes(scopes: readonly string[]): string {
  for (let index = scopes.length - 1; index >= 0 && !scopes[index].startsWith('source.'); index--) {
    const mapped = mapOdinTokenScope(scopes[index])
    if (mapped) {
      return mapped
    }
  }
  return 'source.odin'
}

export async function loadOdinTextMateGrammar(): Promise<LanguageRegistration> {
  const { default: grammars } = await import('shiki/langs/odin.mjs')
  return grammars[0]
}

export function registerOdinLanguage(monaco: MonacoModule): void {
  registerTextMateLanguage(monaco, {
    language: {
      id: ODIN_LANGUAGE_ID,
      extensions: ['.odin'],
      aliases: ['Odin', 'odin']
    },
    configuration: odinLanguageConfiguration,
    loadGrammar: loadOdinTextMateGrammar,
    mapTokenScopes: mapOdinTokenScopes
  })
}
