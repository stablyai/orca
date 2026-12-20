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
