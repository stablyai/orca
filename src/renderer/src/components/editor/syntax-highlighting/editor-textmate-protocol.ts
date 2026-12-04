import type { ThemeRegistrationRaw } from 'shiki/core'

export const EDITOR_TEXTMATE_CHARACTER_LIMIT = 250_000
export const EDITOR_TEXTMATE_LINE_LIMIT = 20_000

export type EditorTextMateLanguage = 'javascript' | 'jsx' | 'typescript' | 'tsx'

export type EditorTextMateRequest =
  | { type: 'init'; language: EditorTextMateLanguage; theme: ThemeRegistrationRaw }
  | { type: 'tokenize'; id: number; text: string }

export type EditorTextMateRange = {
  line: number
  start: number
  end: number
  foreground: string
  fontStyle: number
}

export type EditorTextMateReply =
  | { id: number; ranges: EditorTextMateRange[] }
  | { id: number; failed: true }
