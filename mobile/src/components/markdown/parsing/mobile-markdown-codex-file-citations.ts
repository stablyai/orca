import type MarkdownIt from 'markdown-it'
import type StateInline from 'markdown-it/lib/rules_inline/state_inline.mjs'
import {
  parseCodexFileCitation,
  parseWebSearchCitationMarker
} from '../../../../../src/shared/native-chat/file-access/codex-file-citation'

function citationRule(state: StateInline, silent: boolean): boolean {
  if (!state.env.chatMath) {
    return false
  }
  // Web-search citation markers have no link target; hide them outright.
  if (state.src[state.pos] === '\uE200') {
    const end = parseWebSearchCitationMarker(state.src, state.pos)
    if (end === null || end > state.posMax) {
      return false
    }
    state.pos = end
    return true
  }
  if (state.src[state.pos] !== ':') {
    return false
  }
  const citation = parseCodexFileCitation(state.src, state.pos)
  if (!citation || citation.end > state.posMax) {
    return false
  }
  if (!silent) {
    const inLink =
      'linkLevel' in state && typeof state.linkLevel === 'number' && state.linkLevel > 0
    if (!inLink) {
      state.push('link_open', 'a', 1).attrSet('href', citation.href)
    }
    state.push('text', '', 0).content = citation.label
    if (!inLink) {
      state.push('link_close', 'a', -1)
    }
  }
  state.pos = citation.end
  return true
}

export function mobileMarkdownCodexFileCitations(markdown: MarkdownIt): void {
  markdown.inline.ruler.before('link', 'codex_file_citation', citationRule)
}
