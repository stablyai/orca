// @vitest-environment happy-dom
// Guards against switching to an account that slid under the pointer while usage loaded.
import { afterEach, expect, it } from 'vitest'
import { keepPressOnItem } from './keep-press-on-item'

const MOUSE = 1
const FINGER = 2
const PRESSLESS = -1

let release: (() => void) | undefined

afterEach(() => {
  release?.()
  document.body.replaceChildren()
})

type Step = [type: string, target: string, pointerId?: number, buttons?: number]

/** Items the menu picks: on a click, and on a release that did not begin there, as Radix does. */
function picks(steps: readonly Step[]): string[] {
  document.body.innerHTML =
    '<button id="outside"></button><div id="menu"><p id="header"></p><div role="menuitem" id="mia"></div><div role="menuitem" id="theo"></div></div>'
  const picked: string[] = []
  const down = new Set<string>()
  const pick = ({ type, target, defaultPrevented }: Event): void => {
    if (!(target instanceof Element) || !target.matches('[role=menuitem]')) {
      return
    }
    if (type === 'pointerdown') {
      down.add(target.id)
    } else if (type === 'click') {
      picked.push(target.id)
    } else if (!defaultPrevented && !down.has(target.id)) {
      target.dispatchEvent(new PointerEvent('click', { bubbles: true, pointerId: PRESSLESS }))
    }
  }
  document.body.onpointerdown = pick
  document.body.onpointerup = pick
  document.body.onclick = pick
  release = keepPressOnItem(document.getElementById('menu'))
  for (const [type, target, pointerId = MOUSE, buttons = 0] of steps) {
    const init = { bubbles: true, cancelable: true, pointerId, buttons }
    document
      .getElementById(target)!
      .dispatchEvent(
        type.startsWith('key') ? new KeyboardEvent(type, init) : new PointerEvent(type, init)
      )
  }
  return picked
}

it.each<[name: string, steps: Step[], picked: string[]]>([
  [
    'a press on another account',
    [
      ['pointerdown', 'mia'],
      ['pointerup', 'theo']
    ],
    []
  ],
  [
    'a press on the header',
    [
      ['pointerdown', 'header'],
      ['pointerup', 'theo']
    ],
    []
  ],
  [
    'a finger held on another account',
    [
      ['pointerdown', 'mia', FINGER],
      ['pointerup', 'mia', FINGER],
      ['click', 'theo', FINGER]
    ],
    []
  ],
  [
    'Shift during a press',
    [
      ['pointerdown', 'header'],
      ['keydown', 'menu'],
      ['pointerup', 'theo']
    ],
    []
  ],
  [
    'a mouse move while a finger is held',
    [
      ['pointerdown', 'header', FINGER],
      ['pointermove', 'mia', MOUSE],
      ['pointerup', 'header', FINGER],
      ['click', 'theo', FINGER]
    ],
    []
  ],
  [
    'a mouse click while a finger is held',
    [
      ['pointerdown', 'header', FINGER],
      ['pointerdown', 'mia'],
      ['pointerup', 'mia'],
      ['click', 'mia'],
      ['pointerup', 'header', FINGER],
      ['click', 'theo', FINGER]
    ],
    ['mia']
  ],
  [
    'a plain click',
    [
      ['pointerdown', 'theo'],
      ['pointerup', 'theo'],
      ['click', 'theo']
    ],
    ['theo']
  ],
  [
    'a drag from outside after an unfinished press',
    [
      ['pointerdown', 'mia'],
      ['pointerup', 'outside'],
      ['pointerdown', 'outside'],
      ['pointerup', 'theo']
    ],
    ['theo']
  ],
  [
    'an assistive click after a right or middle click',
    [
      ['pointerdown', 'mia'],
      ['pointerup', 'mia'],
      ['auxclick', 'mia'],
      ['click', 'theo', PRESSLESS]
    ],
    ['theo']
  ]
])('picks only what was pressed: %s', (_name, steps, picked) => {
  expect(picks(steps)).toEqual(picked)
})
