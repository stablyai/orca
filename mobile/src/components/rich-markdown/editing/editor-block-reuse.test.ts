// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { openEditorSurface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from './editor-content'

it('writes every edit made after an earlier write of the same note', () => {
  const { editor, scope } = openEditorSurface(
    'Plan **now**\n\n- [ ] ship\n  - deep\n\n| a |\n| --- |\n| one |\n\nEnd'
  )
  currentMarkdown(scope)

  editor.querySelector('strong')!.firstChild!.textContent = 'later'
  editor.querySelector('td')!.textContent = 'two'
  editor.querySelector('li li')!.lastChild!.textContent = 'deeper'
  expect(currentMarkdown(scope)).toBe(
    'Plan **later**\n\n- [ ] ship\n  - deeper\n\n| a |\n| --- |\n| two |\n\nEnd'
  )

  const task = editor.querySelector('input')!
  task.checked = true
  task.closest('li')!.setAttribute('data-checked', 'true')
  editor.lastElementChild!.remove()
  expect(currentMarkdown(scope)).toBe(
    'Plan **later**\n\n- [x] ship\n  - deeper\n\n| a |\n| --- |\n| two |'
  )
})
