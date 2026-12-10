import { useMemo, useRef } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type {
  MobileNativeChatRowLookups,
  MobileNativeChatRowProps,
  MobileNativeChatSheetDisclosures
} from '../projection/use-mobile-native-chat-row-props'
import { mobileNativeChatSubagentSheetProps } from './mobile-native-chat-subagent-sheet-props'

/** The sheet's rows; a row whose values did not change keeps its previous props object, so a toggle re-renders only its row. */
export function useMobileNativeChatSheetRows(
  messages: readonly NativeChatMessage[],
  prompts: Pick<MobileNativeChatRowLookups, 'receipts' | 'actionablePromptIds'>,
  child: { working: boolean; disclosures: MobileNativeChatSheetDisclosures }
): readonly MobileNativeChatRowProps[] {
  const previous = useRef<ReadonlyMap<string, MobileNativeChatRowProps>>(new Map())
  const { receipts, actionablePromptIds } = prompts
  const { working, disclosures } = child
  return useMemo(() => {
    const rows = mobileNativeChatSubagentSheetProps(
      messages,
      { receipts, actionablePromptIds },
      { working, disclosures }
    )
    const before = previous.current
    const reused = rows.map((row) => {
      const old = before.get(row.rowKey)
      return old && shallowEqualProps(old, row) ? old : row
    })
    previous.current = new Map(
      reused.map((row): [string, MobileNativeChatRowProps] => [row.rowKey, row])
    )
    return reused
  }, [messages, receipts, actionablePromptIds, working, disclosures])
}

function shallowEqualProps(a: MobileNativeChatRowProps, b: MobileNativeChatRowProps): boolean {
  const before = new Map(Object.entries(a))
  const after = Object.entries(b)
  return (
    after.length === before.size &&
    after.every(([key, value]) => before.has(key) && before.get(key) === value)
  )
}
