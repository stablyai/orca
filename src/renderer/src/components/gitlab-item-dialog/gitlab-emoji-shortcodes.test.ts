import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { remarkGitLabEmojiShortcodes } from './gitlab-emoji-shortcodes'

const parser = unified().use(remarkParse)
const transform = remarkGitLabEmojiShortcodes()

function show(node: Nodes): string {
  if ('value' in node) {
    return node.type === 'text' ? node.value : `${node.type}(${node.value})`
  }
  return 'children' in node ? node.children.map(show).join('') : ''
}

function render(markdown: string): string {
  const tree = parser.parse(markdown)
  transform(tree)
  return show(tree)
}

it('uses the glyphs GitLab draws for its names and aliases', () => {
  expect(render(':slight_smile: :cricket: :beetle: :bald: :om: :heart: :point_up:')).toBe(
    '🙂 🏏 🐞 🦲 🕉️ ❤️ ☝️'
  )
  expect(render(':sunglasses: :pencil: :pencil2: :dog: :+1: :thumbsup: :thumbs_up:')).toBe(
    '😎 📝 ✏️ 🐶 👍 👍 👍'
  )
})

it("draws skin-tone names in both of GitLab's spellings", () => {
  expect(
    render(
      ':wave_tone3: :waving_hand_medium_skin_tone: :woman_bouncing_ball_medium_skin_tone: :handshake_light_skin_tone_dark_skin_tone:'
    )
  ).toBe('👋🏽 👋🏽 ⛹🏽‍♀️ 🫱🏻‍🫲🏿')
})

it('leaves names GitLab does not define as typed, custom emoji included', () => {
  expect(render(':stop: :pouting_face: :hugs: :party: :Tada:')).toBe(
    ':stop: :pouting_face: :hugs: :party: :Tada:'
  )
})

it('leaves code, inline code and times as typed', () => {
  expect(render(':tada: `:tada:` at 10:30:45\n\n```\n:tada:\n```')).toBe(
    '🎉 inlineCode(:tada:) at 10:30:45code(:tada:)'
  )
})

it('follows GitLab boundaries: no letter, digit or colon on either side', () => {
  expect(render('(:tada:) a:tada: :tada:b 1:tada: :+1::+1: std::tada::x')).toBe(
    '(🎉) a:tada: :tada:b 1:tada: :+1::+1: std::tada::x'
  )
  expect(render('ดี:+1: x²:tada:')).toBe('ดี:+1: x²🎉')
})

it('leaves text inside raw HTML code, pre and tt as typed', () => {
  expect(render('a <code>:tada:</code> :tada:')).toBe('a html(<code>):tada:html(</code>) 🎉')
  expect(render('<tt>**:tada:**</tt> <pre class="x">:tada:</pre> :+1:')).toBe(
    'html(<tt>):tada:html(</tt>) html(<pre class="x">):tada:html(</pre>) 👍'
  )
})

it('ignores code tags written inside HTML comments', () => {
  expect(render('<!-- wrap logs in <pre> -->\n\nDone :tada:')).toBe(
    'html(<!-- wrap logs in <pre> -->)Done 🎉'
  )
  expect(render('x <!-- <code> --> :tada:')).toBe('x html(<!-- <code> -->) 🎉')
  expect(render('x <!-- a --><code>:tada:<!-- </code> --></code> :+1:')).toBe(
    'x html(<!-- a -->)html(<code>):tada:html(<!-- </code> -->)html(</code>) 👍'
  )
})
