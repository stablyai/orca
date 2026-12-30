import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { pendingInputByDevice } from './simulator-text-input'
import { EmulatorError } from './emulator-errors'
import type { EmulatorGesturePoint } from './emulator-gesture-sender'
import type { NormalizedAxNode } from './serve-sim-ax-normalization'

const NUMBER_PAGE = '1234567890-/:()@.,?!'
const SYMBOL_PAGE = '[]{}#%^*+=_\\~<>'
// Letters, numbers, symbols and back is the longest walk to a key.
const MAX_PAGE_CHANGES = 3

type OnScreenTextInput = {
  udid: string
  text: string
  sensitive: boolean
  readTree: () => Promise<NormalizedAxNode[]>
  send: (points: EmulatorGesturePoint[]) => Promise<void>
}

type Keyboard = {
  keys: Map<string, NormalizedAxNode>
  shift?: NormalizedAxNode
  more: NormalizedAxNode
}

function buttonsIn(nodes: NormalizedAxNode[]): NormalizedAxNode[] {
  return nodes.flatMap((node) => [
    ...(node.type === 'Button' ? [node] : []),
    ...buttonsIn(node.children)
  ])
}

function readKeyboard(tree: NormalizedAxNode[]): Keyboard | null {
  const buttons = buttonsIn(tree)
  const space = buttons.find((node) => node.id === 'space')
  const shift = buttons.find((node) => node.id === 'shift')
  const more = buttons.find((node) => node.id === 'more')
  if (!space || !more) {
    return null
  }
  const keys = new Map([[' ', space]])
  const top = space.frame.y - 4 * space.frame.height
  for (const node of buttons) {
    // An app's own one-letter buttons sit above the keyboard's three key rows.
    if ([...node.label].length === 1 && node.frame.y > top && node.frame.y < space.frame.y) {
      keys.set(node.label, node)
    }
  }
  return { keys, shift, more }
}

function tap({ frame }: NormalizedAxNode): EmulatorGesturePoint[] {
  const x = frame.x + frame.width / 2
  const y = frame.y + frame.height / 2
  return [
    { type: 'begin', x, y },
    { type: 'end', x, y }
  ]
}

const isLetter = (character: string): boolean => character.toLowerCase() !== character.toUpperCase()

const onLetterPage = ({ keys }: Keyboard): boolean => [...keys.keys()].some(isLetter)

/** Characters to tap before iOS may change the page or the shift state. */
function runLength(characters: string[], keys: Keyboard['keys']): number {
  let length = 0
  while (length < characters.length && keys.has(characters[length])) {
    const character = characters[length++]
    if (character === ' ' || (isLetter(character) && character !== character.toLowerCase())) {
      break
    }
  }
  return length
}

function unsupportedCharacter(characters: string[], keys: Keyboard['keys']): string | undefined {
  // iOS turns two spaces into a period and two hyphens into a dash.
  const rewritten = characters.find(
    (character, index) => ' -'.includes(character) && characters[index + 1] === character
  )
  return (
    rewritten ??
    characters.find(
      (character) =>
        !keys.has(character) &&
        !keys.has(character.toLowerCase()) &&
        !keys.has(character.toUpperCase()) &&
        !NUMBER_PAGE.includes(character) &&
        !SYMBOL_PAGE.includes(character)
    )
  )
}

/** Types by tapping the visible iOS keyboard, which leaves it open and never touches the pasteboard. */
export function typeOnScreen(input: OnScreenTextInput): Promise<void> {
  return runKeyedSerializedOperation(pendingInputByDevice, input.udid, () => tapText(input))
}

async function tapText(io: OnScreenTextInput): Promise<void> {
  const characters = [...io.text]
  let keyboard = readKeyboard(await io.readTree())
  if (!keyboard) {
    throw new EmulatorError(
      'emulator_unsupported',
      'Nothing was typed: no on-screen keyboard is open. Tap a text field first.'
    )
  }
  // Only the letter page shows which letters this layout has.
  if (!onLetterPage(keyboard)) {
    await io.send(tap(keyboard.more))
    keyboard = readKeyboard(await io.readTree()) ?? keyboard
  }
  const unsupported = unsupportedCharacter(characters, keyboard.keys)
  if (unsupported !== undefined) {
    throw new EmulatorError(
      'emulator_unsupported',
      `Nothing was typed: the on-screen keyboard cannot type ${io.sensitive ? 'one of the characters' : JSON.stringify(unsupported)} as is. Leave out --on-screen for this text.`
    )
  }
  let typed = 0
  let pageChanges = 0
  while (typed < characters.length) {
    const length = runLength(characters.slice(typed), keyboard.keys)
    if (length > 0) {
      const { keys } = keyboard
      const run = characters.slice(typed, typed + length)
      await io.send(run.flatMap((character) => tap(keys.get(character)!)))
      typed += length
      pageChanges = 0
    } else {
      // Shift changes case on the letter page and swaps numbers with symbols on the other two.
      const next =
        onLetterPage(keyboard) === isLetter(characters[typed]) ? keyboard.shift : keyboard.more
      if (!next || ++pageChanges > MAX_PAGE_CHANGES) {
        throw new EmulatorError(
          'emulator_error',
          `Typed ${typed} of ${characters.length} characters, then found no on-screen key for the next one.`
        )
      }
      await io.send(tap(next))
    }
    if (typed < characters.length) {
      const updated = readKeyboard(await io.readTree())
      if (!updated) {
        throw new EmulatorError(
          'emulator_error',
          `Typed ${typed} of ${characters.length} characters, then the on-screen keyboard closed.`
        )
      }
      keyboard = updated
    }
  }
}
