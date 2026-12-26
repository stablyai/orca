import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'

type Rows = readonly NativeChatMessage[]
type Tail = { from: WeakRef<Rows>; kept: number; scope: 'all' | 'setup' }
const tails = new WeakMap<Rows, Tail>()

/** Rows before `kept` are unchanged. With image previews only the setup cards are guaranteed unchanged. */
export function noteMobileNativeChatRowTail(
  next: Rows,
  from: Rows,
  kept: number,
  scope: Tail['scope']
): void {
  if (next !== from && kept >= 0 && kept <= from.length && kept <= next.length) {
    tails.set(next, { from: new WeakRef(from), kept, scope })
  }
}

export function mobileNativeChatRowTail(rows: Rows): Tail | undefined {
  return tails.get(rows)
}
