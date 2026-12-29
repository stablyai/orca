import type * as Monaco from 'monaco-editor'
import { registerPierreLanguage } from './pierre-language-registration'

export function registerLeanLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  registerPierreLanguage(monaco, {
    language: {
      id: 'lean',
      extensions: ['.lean'],
      aliases: ['Lean 4', 'Lean', 'lean', 'lean4']
    },
    pierreLang: 'lean',
    configuration: {
      comments: { lineComment: '--', blockComment: ['/-', '-/'] },
      brackets: [
        ['{', '}'],
        ['[', ']'],
        ['(', ')'],
        ['⟨', '⟩']
      ],
      // No ' pair: Lean identifiers use primes (h').
      autoClosingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '⟨', close: '⟩' },
        { open: '"', close: '"', notIn: ['string', 'comment'] }
      ]
    }
  })
}
