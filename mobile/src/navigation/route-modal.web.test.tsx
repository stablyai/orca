// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TextInput } from 'react-native'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RouteModal } from './route-modal.web'
import { RouteBackActiveContext } from './route-shown'

// The real page Modal: hiding a covered sheet leans on where react-native-web portals it, and fails silently.
vi.mock('react-native', async () => {
  const page: string = 'react-native-web'
  return import(page)
})

let app: HTMLElement
let root: Root

beforeEach(() => {
  app = document.body.appendChild(document.createElement('div'))
  root = createRoot(app)
})

afterEach(async () => {
  await act(async () => root.unmount())
  app.remove()
})

async function draw(front: boolean, onRequestClose = () => {}) {
  await act(async () =>
    root.render(
      <RouteBackActiveContext value={front}>
        <RouteModal visible onRequestClose={onRequestClose}>
          <TextInput testID="field" />
        </RouteModal>
      </RouteBackActiveContext>
    )
  )
}

const field = () => document.querySelector<HTMLInputElement>('[data-testid="field"]')!

/** The sheet's outermost element: everything the Modal put on the page, backdrop and focus stops included. */
function layer(): HTMLElement {
  const added = [...document.body.querySelectorAll<HTMLElement>(':scope > *')].filter(
    (child) => child !== app
  )
  expect(added).toHaveLength(1)
  expect(added[0].contains(field())).toBe(true)
  return added[0]
}

it('hides the whole sheet, and only the sheet, while another screen is in front', async () => {
  const close = vi.fn()
  await draw(true, close)
  const typed = field()
  typed.value = 'half a name'
  typed.focus()
  expect(layer().style.visibility).toBe('')

  await draw(false, close)
  expect(layer().style.visibility).toBe('hidden')
  expect(app.style.visibility).toBe('')
  expect(document.activeElement).not.toBe(typed)
  document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }))
  expect(close).not.toHaveBeenCalled()

  await draw(true, close)
  expect(layer().style.visibility).toBe('')
  expect(field()).toBe(typed)
  expect(typed.value).toBe('half a name')
  document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }))
  expect(close).toHaveBeenCalledTimes(1)
})
