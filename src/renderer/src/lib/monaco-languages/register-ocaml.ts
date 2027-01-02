import type * as Monaco from 'monaco-editor'
import { registerPierreLanguage } from './pierre-language-registration'

export function registerOcamlLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  registerPierreLanguage(monaco, {
    language: { id: 'ocaml', extensions: ['.ml', '.mli'], aliases: ['OCaml', 'ocaml'] },
    pierreLang: 'ocaml',
    configuration: {
      // OCaml has no line comment.
      comments: { blockComment: ['(*', '*)'] },
      brackets: [
        ['{', '}'],
        ['[', ']'],
        ['(', ')']
      ],
      // No ' pair: OCaml type variables ('a) and names (x') use single quotes.
      autoClosingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '"', close: '"', notIn: ['string', 'comment'] }
      ],
      surroundingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '"', close: '"' },
        { open: "'", close: "'" }
      ],
      folding: {
        markers: { start: /^\s*\(\*\s*#region\b/, end: /^\s*\(\*\s*#endregion\b/ }
      }
    }
  })
}
