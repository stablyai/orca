import type * as Monaco from 'monaco-editor'
import { registerPierreLanguage } from './pierre-language-registration'

export function registerCMakeLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  registerPierreLanguage(monaco, {
    language: {
      id: 'cmake',
      filenames: ['CMakeLists.txt'],
      aliases: ['CMake', 'cmake']
    },
    pierreLang: 'cmake',
    configuration: {
      comments: { lineComment: '#', blockComment: ['#[[', ']]'] },
      brackets: [['(', ')']],
      autoClosingPairs: [
        { open: '(', close: ')' },
        { open: '"', close: '"', notIn: ['string', 'comment'] }
      ]
    }
  })
}
