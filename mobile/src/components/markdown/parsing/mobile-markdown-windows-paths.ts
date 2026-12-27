import type MarkdownIt from 'markdown-it'
import {
  MAX_WINDOWS_PATH_LENGTH,
  MAX_WINDOWS_PATH_ROOT_LENGTH,
  windowsPathLength
} from '../../../../../src/shared/markdown/windows-path-text'
import { withSpacedFileDestinations } from './mobile-markdown-spaced-file-destinations'

/** Where the Windows path that goes on at the backslash `at` ends; `at` itself when there is none. */
function pathEnd(text: string, at: number, max: number, inDestination = false): number {
  const before = text.slice(Math.max(0, at - MAX_WINDOWS_PATH_ROOT_LENGTH), at)
  const line = text.slice(at, Math.min(max, at + MAX_WINDOWS_PATH_LENGTH)).split('\n', 1)[0]!
  return at + windowsPathLength(before, line, inDestination)
}

/** Desktop chat's Windows paths (src/shared/markdown/remark-windows-paths.ts) for markdown-it, in spaced link destinations too. */
export function mobileMarkdownWindowsPaths(markdown: MarkdownIt): void {
  let inChat = false
  markdown.core.ruler.before('block', 'windows_path_scope', ({ env }) => {
    inChat = env.chatMath === true
  })
  markdown.inline.ruler.before('escape', 'windows_path', (state, silent) => {
    if (!inChat || state.src[state.pos] !== '\\') {
      return false
    }
    const end = pathEnd(state.src, state.pos, state.posMax)
    if (end === state.pos) {
      return false
    }
    if (!silent) {
      state.pending += state.src.slice(state.pos, end)
    }
    state.pos = end
    return true
  })
  const { parseLinkDestination } = markdown.helpers
  const parseChatDestination = withSpacedFileDestinations(
    markdown.helpers,
    markdown.utils.unescapeAll
  )
  markdown.helpers.parseLinkDestination = (src, start, max) => {
    const link = (inChat ? parseChatDestination : parseLinkDestination)(src, start, max)
    const inBrackets = src[start] === '<' ? 1 : 0
    const typed = src.slice(start + inBrackets, link.pos - inBrackets)
    const at = typed.indexOf('\\')
    if (inChat && link.ok && at !== -1) {
      const end = pathEnd(typed, at, typed.length, true)
      if (end > at) {
        const { unescapeAll } = markdown.utils
        link.str =
          unescapeAll(typed.slice(0, at)) + typed.slice(at, end) + unescapeAll(typed.slice(end))
      }
    }
    return link
  }
}
