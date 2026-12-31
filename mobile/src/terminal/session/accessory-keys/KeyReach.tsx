import { View } from 'react-native'

export type KeyReachInsets = { top: number; bottom: number; left?: number; right?: number }

/** Carries a key's touch past the box it draws, which `hitSlop` can't: the page ignores it. Goes inside the key. */
export function KeyReach({ top, bottom, left = 0, right = 0 }: KeyReachInsets) {
  return (
    <View
      style={{ position: 'absolute', top: -top, bottom: -bottom, left: -left, right: -right }}
    />
  )
}
