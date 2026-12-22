// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown, emitChange } from '../editing/editor-content'

const tickFirstBox = (editor: HTMLElement) => {
  editor.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked = true
}
const removeSecondList = (editor: HTMLElement) => editor.querySelectorAll('ul')[1]!.remove()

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

it.each([
  ['1. a\n2. b\n3. c', '1. a\n2. new\n3. b\n4. c'],
  ['3. a\n7. b', '3. a\n4. new\n7. b'],
  ['1. a\n1. b', '1. a\n1. new\n1. b'],
  ['1. [x] a\n2. [ ] b', '1. [x] a\n2. [ ] new\n3. [ ] b']
])('numbers the item Enter adds to %j, and returns to the source on undo', (markdown, saved) => {
  const { scope, editor } = surface(markdown)
  const first = editor.querySelector('li')!

  // The engine copies the item's attributes, never its children.
  first.insertAdjacentHTML('afterend', first.outerHTML.replace(/>.*/s, '><p>new</p></li>'))
  const added = first.nextElementSibling!
  emitChange(scope)
  expect(currentMarkdown(scope)).toBe(saved)

  added.remove()
  emitChange(scope)
  expect(currentMarkdown(scope)).toBe(markdown)
})
