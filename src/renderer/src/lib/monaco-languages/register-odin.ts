import type * as Monaco from 'monaco-editor'
import { registerPierreLanguage } from './pierre-language-registration'

export function registerOdinLanguage(monaco: Pick<typeof Monaco, 'languages'>): void {
  registerPierreLanguage(monaco, {
    language: {
      id: 'odin',
      extensions: ['.odin'],
      aliases: ['Odin', 'odin']
    },
    pierreLang: 'odin'
  })
}
