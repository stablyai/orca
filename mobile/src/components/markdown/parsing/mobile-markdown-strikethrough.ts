import type MarkdownIt from 'markdown-it'
import type { MathEnv } from '../math/mobile-markdown-math'

const TILDE = 0x7e

/** GitHub text's strikethrough as desktop's gfm() reads it: `~one~` and `~~two~~` strike, a run of
 *  three or more tildes stays text, and a run closes only a run of its own length. Chat keeps
 *  markdown-it's `~~` rule, so ranges like `1~2` stay text there, like desktop chat. */
export function mobileMarkdownGitHubStrikethrough(markdown: MarkdownIt): void {
  markdown.inline.ruler.before('strikethrough', 'github_strikethrough', (state, silent) => {
    const env: MathEnv = state.env
    if (silent || env.chatMath || state.src.charCodeAt(state.pos) !== TILDE) {
      return false
    }
    const run = state.scanDelims(state.pos, true)
    state.push('text', '', 0).content = state.src.slice(state.pos, state.pos + run.length)
    if (run.length <= 2) {
      // The marker is the run's negative length: no character code, and only equal runs pair.
      state.delimiters.push({
        marker: -run.length,
        length: 0,
        token: state.tokens.length - 1,
        end: -1,
        open: run.can_open,
        close: run.can_close
      })
    }
    state.pos += run.length
    return true
  })
  markdown.inline.ruler2.after('strikethrough', 'github_strikethrough', (state) => {
    const lists = [state.delimiters, ...state.tokens_meta.map((meta) => meta?.delimiters ?? [])]
    for (const delimiters of lists) {
      for (const open of delimiters) {
        if (open.marker >= 0 || open.end === -1) {
          continue
        }
        const strike = { tag: 's', markup: '~'.repeat(-open.marker), content: '' }
        Object.assign(state.tokens[open.token]!, strike, { type: 's_open', nesting: 1 })
        Object.assign(state.tokens[delimiters[open.end]!.token]!, strike, {
          type: 's_close',
          nesting: -1
        })
      }
    }
    return true
  })
}
