import type * as Monaco from 'monaco-editor'
import { registerPierreLanguage } from './pierre-language-registration'

export function registerMakeLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  registerPierreLanguage(monaco, {
    language: {
      id: 'makefile',
      extensions: ['.mk', '.make'],
      filenames: ['Makefile', 'GNUmakefile'],
      aliases: ['Makefile', 'make']
    },
    pierreLang: 'make',
    configuration: {
      comments: { lineComment: '#' },
      brackets: [
        ['(', ')'],
        ['{', '}'],
        ['[', ']']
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
  })
}
