// @vitest-environment happy-dom
// Guards against switching to an account that slid under the pointer while usage loaded.
import { afterEach, expect, it } from 'vitest'
import { keepPressOnItem } from './keep-press-on-item'

let release: (() => void) | undefined

afterEach(() => {
  release?.()
  document.body.replaceChildren()
})

function openMenu() {
  document.body.innerHTML =
    '<button id="outside"></button><div id="menu"><p id="header"></p><div role="menuitem" id="mia"></div><div role="menuitem" id="theo"></div></div>'
  const at = (id: string) => document.getElementById(id)!
  const picked: string[] = []
  // Radix picks from React's listener, above the menu.
  document.body.onclick = (event) => {
    if (event.target instanceof Element && event.target.matches('[role=menuitem]')) {
      picked.push(event.target.id)
    }
  }
  release = keepPressOnItem(at('menu'))
  const fire = (id: string, type: string) =>
    at(id).dispatchEvent(new Event(type, { bubbles: true }))
  return { at, fire, picked }
}

it.each(['mia', 'header'])('picks nothing when a press on %s ends on another account', (start) => {
  const { at, fire, picked } = openMenu()
  fire(start, 'pointerdown')
  fire('theo', 'pointerup')
  at('theo').click()
  expect(picked).toEqual([])
})

it('picks nothing when a held finger ends over another account', () => {
  const { at, fire, picked } = openMenu()
  fire('mia', 'pointerdown')
  // Touch keeps the release on the pressed row; only the click lands on the other one.
  fire('mia', 'pointerup')
  at('theo').click()
  expect(picked).toEqual([])
})

it('picks from a drag that began outside, also after a row press released outside', () => {
  const { at, fire, picked } = openMenu()
  fire('mia', 'pointerdown')
  fire('outside', 'pointerup')
  fire('outside', 'pointerdown')
  fire('theo', 'pointerup')
  at('theo').click()
  expect(picked).toEqual(['theo'])
})

it.each([
  ['a right click', 'auxclick'],
  ['middle-click scrolling', 'pointermove']
])('picks for an assistive tool after %s on another account', (_press, end) => {
  const { at, fire, picked } = openMenu()
  fire('mia', 'pointerdown')
  fire('mia', 'pointerup')
  at('mia').dispatchEvent(new PointerEvent(end, { bubbles: true, buttons: 0 }))
  at('theo').click()
  expect(picked).toEqual(['theo'])
})

it('keeps guarding while the button is held and the pointer moves', () => {
  const { at, fire, picked } = openMenu()
  fire('mia', 'pointerdown')
  at('mia').dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 1 }))
  fire('theo', 'pointerup')
  at('theo').click()
  expect(picked).toEqual([])
})
