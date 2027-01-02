import type { RefObject } from 'react'
import type { TextInputInstance } from 'react-native'

export type TextScrollEdges = { above: boolean; below: boolean }

const NONE: TextScrollEdges = { above: false, below: false }

/** Whether text is scrolled out of sight above or below. A native field doesn't say. */
export function useTextInputScrollEdges(
  _input: RefObject<TextInputInstance | null>,
  _value: string
): { edges: TextScrollEdges; onScroll: (() => void) | undefined } {
  return { edges: NONE, onScroll: undefined }
}
