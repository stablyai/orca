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
  orientation?: 'portrait' | 'landscape'
  /** The host left out some children of a very large tree. */
  truncated?: boolean
}

export type AxMatch = { x: number; y: number; enabled: boolean }

type LabelTest = (nodeLabel: string) => boolean

function onScreenMatches(node: AxNode, test: LabelTest): AxMatch[] {
  const inner = (node.children ?? []).flatMap((child) => onScreenMatches(child, test))
  // The innermost match wins: a screen or button often repeats the label of the text inside it.
  if (inner.length > 0) {
    return inner
  }
  const labels = [node.label, node.text, node.contentDesc]
  return labels.some((label) => label !== undefined && test(label.trim()))
    ? onScreenCenter(node)
    : []
}

function hasArea(frame: AxFrame | undefined): frame is AxFrame {
  return frame !== undefined && frame.width > 0 && frame.height > 0
}

function onScreenCenter({ frame, enabled }: AxNode): AxMatch[] {
  if (!hasArea(frame)) {
    return []
  }
  const x = frame.x + frame.width / 2
  const y = frame.y + frame.height / 2
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [{ x, y, enabled: enabled !== false }] : []
}

function axRoots(tree: unknown): AxNode[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host's own tree; every field is read as optional.
  return (Array.isArray(tree) ? tree : [tree]) as AxNode[]
}

/** Set on iOS trees only; Android taps already follow the rotation. */
export function axTreeOrientation(tree: unknown): AxNode['orientation'] {
  return axRoots(tree)[0]?.orientation
}

/** Whether anything in the tree has a position; a screen that is still starting has none. */
export function hasAxFrames(tree: unknown): boolean {
  const hasFrame = (node: AxNode): boolean =>
    hasArea(node.frame) || (node.children ?? []).some(hasFrame)
  return axRoots(tree).some(hasFrame)
}

/** Whether a missing label proves it is off screen: not in an empty tree, one without positions, or a cut-off one. */
export function isCompleteAxTree(tree: unknown): boolean {
  const isWhole = (node: AxNode): boolean =>
    node.truncated !== true && (node.children ?? []).every(isWhole)
  return axRoots(tree).every(isWhole) && hasAxFrames(tree)
}

/** On-screen elements labelled `label`; a whole label beats one line of a multi-line label. */
export function findAxMatches(tree: unknown, label: string): AxMatch[] {
  const roots = axRoots(tree)
  const wanted = label.trim()
  const find = (test: LabelTest): AxMatch[] => roots.flatMap((root) => onScreenMatches(root, test))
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
    if (!isCompleteAxTree(tree)) {
      throw new RuntimeClientError(
        'emulator_element_not_found',
        `"${label}" is not in the accessibility tree, which is empty or incomplete. Retry, or tap by coordinates.`
      )
    }
    throw new RuntimeClientError(
      'emulator_element_not_found',
      `No element on screen is labelled "${label}". Run \`orca emulator ax\` to see the labels, or scroll to it first.`
    )
  }
  if (matches.length > 1) {
    const centers = matches.map(({ x, y }) => `${x.toFixed(4)} ${y.toFixed(4)}`).join(', ')
    const orientation = axTreeOrientation(tree)
    // Coordinate taps ignore iOS rotation, and an upside-down app's tree also says portrait.
    const advice =
      orientation === 'portrait'
        ? 'Unless the simulator is upside down, tap one by its coordinates.'
        : 'Tap one by its coordinates.'
    const hint = orientation === 'landscape' ? '.' : `, centered at: ${centers}. ${advice}`
    throw new RuntimeClientError(
      'emulator_element_ambiguous',
      `${matches.length} elements are labelled "${label}"${hint}`
    )
  }
  if (!match.enabled) {
    throw new RuntimeClientError('emulator_element_disabled', `"${label}" is disabled.`)
  }
  return match
}
