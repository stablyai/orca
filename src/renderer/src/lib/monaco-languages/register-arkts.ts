import type * as Monaco from 'monaco-editor'
import { arkTsLexerInput } from '../syntax-highlighting/arkts'
import { registerPierreLanguage } from './pierre-language-registration'

const configuration: Monaco.languages.LanguageConfiguration = {
  comments: { lineComment: '//', blockComment: ['/*', '*/'] },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')']
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"', notIn: ['string'] },
    { open: "'", close: "'", notIn: ['string'] },
    { open: '`', close: '`', notIn: ['string'] }
  ]
}

export function registerArkTsLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  registerPierreLanguage(monaco, {
    language: { id: 'ets', extensions: ['.ets', '.d.ets'], aliases: ['ArkTS', 'arkts', 'ets'] },
    pierreLang: 'typescript',
    prepareLine: arkTsLexerInput,
    configuration
  })
}
