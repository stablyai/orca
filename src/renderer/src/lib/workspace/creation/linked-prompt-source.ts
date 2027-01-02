import type { SmartWorkspaceNameSelection } from './smart-workspace-name-field-model'

/** An issue or PR as the task names it: `token` is its number, which is what the agent reads. */
export type LinkedPromptSource = {
  token: string
  title: string
  kind: SmartWorkspaceNameSelection['kind']
}

const CJK = String.raw`[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}\uFF01-\uFF60\u201C\u201D\u2018\u2019\u2026\u2014]`
// CJK text has no space before the #, nor after its number: `修复#12的问题` is past it. After any
// other word the # is part of it, as in `C#`.
const TYPED_SOURCE = new RegExp(String.raw`(?:^|\s|${CJK}(?!#\d+${CJK}))#([^\s#]{0,80})$`, 'u')
// A prompt that starts with `!` is a shell command to some agents, so a merge request is `MR !12`.
const SOURCE_TOKEN = /^(?:(?:#|MR !)\d+|[A-Z][A-Z\d]*-\d+)(?=\s|$)/

type LinkedWorkItemIdentifiers = {
  linearIdentifier?: string | null
  jiraIdentifier?: string | null
}

/** Null for a branch, which has no number to put in a sentence. */
export function linkedPromptSource(
  selection: SmartWorkspaceNameSelection | null,
  linkedWorkItem?: LinkedWorkItemIdentifiers | null
): LinkedPromptSource | null {
  if (!selection || selection.kind === 'branch') {
    return null
  }
  if (selection.kind === 'linear' || selection.kind === 'jira') {
    const token = (
      selection.kind === 'linear'
        ? (linkedWorkItem?.linearIdentifier ?? linkedWorkItem?.jiraIdentifier)
        : (linkedWorkItem?.jiraIdentifier ?? linkedWorkItem?.linearIdentifier)
    )?.trim()
    if (token) {
      return { token, title: selection.label.trim(), kind: selection.kind }
    }
  }
  const token = SOURCE_TOKEN.exec(selection.label)?.[0]
  return token
    ? { token, title: selection.label.slice(token.length).trim(), kind: selection.kind }
    : null
}

/** Where `text` names the source on its own, not inside a longer number or word; -1 where it doesn't. */
export function sourceTokenIndex(text: string, token: string): number {
  for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + 1)) {
    if (!/[\w#!/-]$/.test(text.slice(0, at)) && !/^[\w-]/.test(text.slice(at + token.length))) {
      return at
    }
  }
  return -1
}

/** The # being typed right before the caret; a space ends it, so "# Heading" and "#12 and" are text. */
export function typedSourceQuery(
  text: string,
  at = text.length
): { from: number; query: string } | null {
  // Include the preceding boundary so slicing never makes an embedded # look standalone. A character
  // outside the basic plane takes two places: 80 in the query, one before the #.
  const match = TYPED_SOURCE.exec(text.slice(Math.max(0, at - 163), at))
  if (!match) {
    return null
  }
  const from = at - match[1].length - 1
  // In `https://example.com/文档#12` it is part of the address.
  return /(?::\/\/|\bwww\.)\S*$/i.test(text.slice(Math.max(0, from - 2048), from))
    ? null
    : { from, query: match[1] }
}
