import { Modal, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useBackClaim } from '../../../../navigation/use-back-claim'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { useMobileNativeChatSheetRows } from './use-mobile-native-chat-sheet-rows'
import { useMobileNativeChatSheetDisclosures } from './use-mobile-native-chat-sheet-disclosures'
import { MobileNativeChatSubagentSheetHeader } from './MobileNativeChatSubagentSheetHeader'
import { MobileNativeChatSubagentSheetBanner } from './MobileNativeChatSubagentSheetBanner'
import {
  MobileNativeChatSubagentSheetList,
  type MobileNativeChatSubagentSheetHistory
} from './MobileNativeChatSubagentSheetList'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'

export function MobileNativeChatSubagentSheet({
  title,
  subtitle,
  messages: sheetMessages,
  fontScale,
  entry,
  chain,
  entries,
  available,
  receipts,
  actionablePromptIds,
  waitingPrompt,
  onClose,
  onOpen,
  history
}: {
  title: string
  subtitle?: string
  messages: readonly NativeChatMessage[]
  fontScale: number
  entry?: NativeChatSubagentEntry
  chain: readonly string[]
  entries: ReadonlyMap<string, NativeChatSubagentEntry>
  /** Ids whose rows this chat holds, so nested groups in the sheet stay tappable. */
  available: ReadonlySet<string>
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  actionablePromptIds: readonly string[] | undefined
  waitingPrompt: { kind: 'permission' | 'question' } | null
  onClose: () => void
  onOpen: (agentId: string | null) => void
  history?: MobileNativeChatSubagentSheetHistory
}): React.JSX.Element {
  // The shown child's id scopes its disclosures, so opening another child starts them closed.
  const disclosures = useMobileNativeChatSheetDisclosures(chain.at(-1) ?? '')
  const working = entry?.state === 'working'
  const rows = useMobileNativeChatSheetRows(
    sheetMessages,
    { receipts, actionablePromptIds },
    { working, disclosures }
  )
  const styles = useThemedStyles(stylesSheet)
  const insets = useSafeAreaInsets()
  const parentId = chain.length > 1 ? chain[chain.length - 2]! : null
  const parentEntry = parentId ? entries.get(parentId) : undefined
  // The sheet mounts only while open, so the claim is released when it closes.
  useBackClaim(() => {
    onClose()
    return true
  })
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View
        style={[
          styles.sheet,
          {
            paddingTop: insets.top,
            paddingRight: insets.right,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left
          }
        ]}
      >
        <MobileNativeChatSubagentSheetHeader
          title={title}
          subtitle={subtitle}
          fontScale={fontScale}
          parentId={parentId}
          parentLabel={parentEntry?.label}
          onClose={onClose}
          onOpen={onOpen}
        />
        <MobileNativeChatSubagentSheetBanner
          waitingPrompt={waitingPrompt}
          childLabel={title}
          onShowParent={onClose}
        />
        <MobileNativeChatSubagentSheetList
          key={chain[chain.length - 1]}
          history={history}
          rows={rows}
          fontScale={fontScale}
          available={available}
          onOpen={onOpen}
        />
      </View>
    </Modal>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  sheet: {
    flex: 1,
    backgroundColor: colors.chatCanvas
  }
}))
