// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

const tickFirstBox = (editor: HTMLElement) => {
  editor.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked = true
}
const removeSecondList = (editor: HTMLElement) => editor.querySelectorAll('ul')[1]!.remove()

it.each([
  [
    'after Enter left it',
    '<ul><li>one</li><ul><li>a</li></ul><li>new</li></ul>',
    '- one\n  - a\n- new'
  ],
  [
    'split around a new step, where CommonMark wants a blank line before a 2',
    '<ol><li value="9">one</li><ol><li>a</li></ol><li value="10">new</li><ol><li value="2">b</li></ol></ol>',
    '9. one\n   1. a\n10. new\n\n    2. b'
  ],
  [
    "split off below a paragraph that follows the item's own list",
    '<ul><li data-item-blocks="">one<ul><li>a</li></ul><p>para</p></li><ol><li value="2">b</li></ol></ul>',
    '- one\n  - a\n\n  para\n\n  2. b'
  ],
  [
    'two levels down',
    '<ul><li>one<ul><li>a</li><ul><li>x</li></ul><li>new</li></ul></li></ul>',
    '- one\n  - a\n    - x\n  - new'
  ],
  ['with no item above it', '<ul><ul><li>a</li></ul><li>two</li></ul>', '- a\n- two']
])('keeps a list directly under a list %s', (_, html, saved) => {
  const { scope, editor } = surface('')
  editor.innerHTML = html

  expect(currentMarkdown(scope)).toBe(saved)
  expect(currentMarkdown(surface(saved).scope)).toBe(saved)
})

it.each([
  [
    '- [ ] Standup\n- [ ] Review PR\n- Lunch',
    tickFirstBox,
    '- [x] Standup\n- [ ] Review PR\n- Lunch'
  ],
  ['- a\n- [ ] b\n- c', tickFirstBox, '- a\n- [x] b\n- c'],
  ['- [ ] a\n- b\n- [ ] c', tickFirstBox, '- [x] a\n- b\n- [ ] c'],
  ['- [ ] a\n\n- b', tickFirstBox, '- [x] a\n\n- b'],
  ['- [ ] x\n\n- [ ] a\n- b', removeSecondList, '- [ ] x\n\n- b']
])('saves only the edit to the checklist %j', (markdown, edit, saved) => {
  const { scope, editor } = surface(markdown)

  edit(editor)
  expect(currentMarkdown(scope)).toBe(saved)
})
