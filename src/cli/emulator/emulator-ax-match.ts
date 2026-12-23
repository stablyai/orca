import { RuntimeClientError } from '../runtime/connection/types'

type AxFrame = { x: number; y: number; width: number; height: number }

/** The fields shared by the Android and iOS trees that `emulator.ax` returns. */
type AxNode = {
  label?: string
  text?: string
  contentDesc?: string
  enabled?: boolean
  frame?: AxFrame
  children?: AxNode[]
}

export type AxMatch = { x: number; y: number; enabled: boolean }

type LabelTest = (nodeLabel: string) => boolean

function matchingNodes(node: AxNode, test: LabelTest): AxNode[] {
  const inner = (node.children ?? []).flatMap((child) => matchingNodes(child, test))
  // The innermost match wins: a screen or button often repeats the label of the text inside it.
  if (inner.length > 0) {
    return inner
  }
  const labels = [node.label, node.text, node.contentDesc]
  return labels.some((label) => label !== undefined && test(label.trim())) ? [node] : []
}

function onScreenCenter({ frame, enabled }: AxNode): AxMatch[] {
  if (!frame || frame.width <= 0 || frame.height <= 0) {
    return []
  }
  const x = frame.x + frame.width / 2
  const y = frame.y + frame.height / 2
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [{ x, y, enabled: enabled !== false }] : []
}

/** On-screen elements labelled `label`; a whole label beats one line of a multi-line label. */
export function findAxMatches(tree: unknown, label: string): AxMatch[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host's own tree; every field is read as optional.
  const roots = (Array.isArray(tree) ? tree : [tree]) as AxNode[]
  const wanted = label.trim()
  const find = (test: LabelTest): AxMatch[] =>
    roots.flatMap((root) => matchingNodes(root, test)).flatMap(onScreenCenter)
  const whole = find((nodeLabel) => nodeLabel === wanted)
  return whole.length > 0
    ? whole
    : find((nodeLabel) => nodeLabel.split('\n').some((line) => line.trim() === wanted))
}

/** The one element to tap; throws instead of guessing between several. */
export function requireSingleAxMatch(tree: unknown, label: string): AxMatch {
  const matches = findAxMatches(tree, label)
  const [match] = matches
  if (!match) {
    throw new RuntimeClientError(
      'emulator_element_not_found',
      `No element on screen is labelled "${label}". Run \`orca emulator ax\` to see the labels, or scroll to it first.`
    )
  }
  if (matches.length > 1) {
    const centers = matches.map(({ x, y }) => `${x.toFixed(4)} ${y.toFixed(4)}`).join(', ')
    throw new RuntimeClientError(
      'emulator_element_ambiguous',
      `${matches.length} elements are labelled "${label}", centered at: ${centers}. Tap one by its coordinates.`
    )
  }
  if (!match.enabled) {
    throw new RuntimeClientError('emulator_element_disabled', `"${label}" is disabled.`)
  }
  return match
}
