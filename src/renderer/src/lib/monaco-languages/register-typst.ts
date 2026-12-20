import type * as Monaco from 'monaco-editor'
import { registerPierreLanguage } from './pierre-language-registration'

export const TYPST_LANGUAGE_ID = 'typst'

export const typstLanguageConfiguration: Monaco.languages.LanguageConfiguration = {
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
    { open: '"', close: '"' }
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' }
  ]
}

export function registerTypstLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  registerPierreLanguage(monaco, {
    language: {
      id: TYPST_LANGUAGE_ID,
      extensions: ['.typ'],
      aliases: ['Typst', 'typst']
    },
    pierreLang: 'typst',
    configuration: typstLanguageConfiguration
  })
}
