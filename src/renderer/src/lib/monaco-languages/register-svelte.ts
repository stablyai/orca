import type * as Monaco from 'monaco-editor'
import { registerPierreLanguage } from './pierre-language-registration'

// A real grammar (same one the Markdown svelte fences use) instead of a Monarch
// hand-rolled one: Monarch's single-slot line embeds cannot keep TypeScript alive
// across nested braces (#77913).
export function registerSvelteLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  registerPierreLanguage(monaco, {
    language: {
      id: 'svelte',
      extensions: ['.svelte'],
      aliases: ['Svelte']
    },
    pierreLang: 'svelte',
    configuration: {
      comments: { blockComment: ['<!--', '-->'] },
      brackets: [
        ['{', '}'],
        ['[', ']'],
        ['(', ')'],
        ['<', '>']
      ],
      autoClosingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '"', close: '"', notIn: ['string', 'comment'] },
        { open: "'", close: "'", notIn: ['string', 'comment'] },
        { open: '`', close: '`' }
      ],
      surroundingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '<', close: '>' },
        { open: '"', close: '"' },
        { open: "'", close: "'" },
        { open: '`', close: '`' }
      ]
    }
  })
}
