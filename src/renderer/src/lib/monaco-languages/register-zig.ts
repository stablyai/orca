import type * as Monaco from 'monaco-editor'
import { registerPierreLanguage } from './pierre-language-registration'

export function registerZigLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  registerPierreLanguage(monaco, {
    language: { id: 'zig', extensions: ['.zig'], aliases: ['Zig', 'zig'] },
    pierreLang: 'zig',
    configuration: {
      comments: { lineComment: '//' },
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
      ]
    }
  })
}
