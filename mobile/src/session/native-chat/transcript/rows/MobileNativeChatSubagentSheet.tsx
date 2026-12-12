import { useContext, useMemo } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { useMobileNativeChatSheetRows } from './use-mobile-native-chat-sheet-rows'
import {
  MobileNativeChatItemSourceContext,
  MobileNativeChatRootItemSourceContext
} from '../projection/mobile-native-chat-item-read'
import {
  useMobileNativeChatDetailSource,
  useMobileNativeChatMessageDetail
} from '../projection/use-mobile-native-chat-message-detail'
import { useMobileNativeChatSheetDisclosures } from './use-mobile-native-chat-sheet-disclosures'
import { MobileNativeChatSubagentSheetHeader } from './MobileNativeChatSubagentSheetHeader'
import { MobileNativeChatSubagentSheetStop } from './MobileNativeChatSubagentSheetStop'
import { MobileNativeChatSubagentNeedsYouLine } from './MobileNativeChatSubagentNeedsYouLine'
import type { MobileStructuredBackgroundTasks } from '../../input/tasks/use-mobile-structured-background-tasks'
import { MobileNativeChatSubagentSheetBanner } from './MobileNativeChatSubagentSheetBanner'
import {
  MobileNativeChatSubagentSheetList,
  type MobileNativeChatSubagentSheetHistory
} from './MobileNativeChatSubagentSheetList'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { NativeChatSubagentSwitcherItem } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-switcher-items'

export function MobileNativeChatSubagentSheet({
  title,
  messages: sheetMessages,
  fontScale,
  entry,
  chain,
  entries,
  switcher,
  available,
  receipts,
  actionablePromptIds,
  promptCard,
  prompt,
  needsYou,
  waitingLine,
  backgroundTasks,
  visible,
  onClose,
  onAfterClose,
  onOpen,
  history
}: {
  title: string
  messages: readonly NativeChatMessage[]
  fontScale: number
  entry?: NativeChatSubagentEntry
  chain: readonly string[]
  entries: ReadonlyMap<string, NativeChatSubagentEntry>
  /** The subagents the menu lists, which the sheet can open. */
  switcher: readonly NativeChatSubagentSwitcherItem[]
  /** Ids whose rows this chat holds, so nested groups in the sheet stay tappable. */
  available: ReadonlySet<string>
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  actionablePromptIds: readonly string[] | undefined
  /** The shown child's open prompt card, answered here under the transcript. */
  promptCard?: React.ReactNode
  /** The task the main agent gave the open subagent, drawn as the oldest row; none when the provider reports none. */
  prompt?: string | null
  /** The open subagent's own prompt waits on the person. */
  needsYou: boolean
  /** Another agent's prompt waits on the person: pinned under the header, with Show when the drawer can open it. */
  waitingLine: { label: string | null; onShow?: () => void } | null
  /** The structured session's background tasks, whose agents-strip row gives the open subagent's Stop. */
  backgroundTasks?: MobileStructuredBackgroundTasks | null
  /** False slides the drawer away; it keeps showing this child until onAfterClose. */
  visible: boolean
  onClose: () => void
  onAfterClose: () => void
  onOpen: (agentId: string | null) => void
  history?: MobileNativeChatSubagentSheetHistory
}): React.JSX.Element {
  // The shown child's id scopes its disclosures, so opening another child starts them closed.
  const disclosures = useMobileNativeChatSheetDisclosures(chain.at(-1) ?? '')
  const working = entry?.state === 'working'
  // The chat's item source, with this child's own originals, so shortened output and messages load in full here too.
  const root = useContext(MobileNativeChatRootItemSourceContext)
  const client = root?.client,
    sessionId = root?.sessionId
  const itemSource = useMemo(
    () => (client && sessionId ? { client, sessionId } : null),
    [client, sessionId]
  )
  const fullContent = useMobileNativeChatMessageDetail(sheetMessages, itemSource)
  const childSource = useMobileNativeChatDetailSource(itemSource, fullContent.detail)
  const rows = useMobileNativeChatSheetRows(
    fullContent.messages,
    { receipts, actionablePromptIds },
    { working, disclosures }
  )
  const styles = useThemedStyles(stylesSheet)
  const { height } = useWindowDimensions()
  const parentId = chain.length > 1 ? chain[chain.length - 2]! : null
  const parentLabel =
    switcher.find((item) => item.id === parentId)?.label ??
    (parentId ? entries.get(parentId)?.label : undefined)
  const openId = chain.at(-1)
  // The drawer claims Back, swipe-down and the dimmed chat behind it; each closes the sheet.
  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      // As desktop's Esc: a nested child goes up a level; the top level closes.
      onBack={
        parentId
          ? () => {
              onOpen(parentId)
              return true
            }
          : undefined
      }
      onAfterClose={onAfterClose}
      fillAvailable
      fillRatio={height < DRAWER_FULL_BELOW ? 1 : DRAWER_SHARE}
      surface="chat"
      contentScrollable={false}
      dragContentToDismiss={false}
    >
      <View style={styles.sheet}>
        <MobileNativeChatSubagentSheetHeader
          title={title}
          agentId={openId}
          entry={entry}
          entries={entries}
          switcher={switcher}
          needsYou={needsYou}
          stop={
            backgroundTasks && openId ? (
              <MobileNativeChatSubagentSheetStop
                agentId={openId}
                name={title}
                tasks={backgroundTasks}
              />
            ) : null
          }
          fontScale={fontScale}
          parentId={parentId}
          parentLabel={parentLabel}
          onClose={onClose}
          onOpen={onOpen}
        />
        {waitingLine ? (
          <MobileNativeChatSubagentNeedsYouLine
            label={waitingLine.label}
            onShow={waitingLine.onShow}
            fontScale={fontScale}
          />
        ) : null}
        <MobileNativeChatItemSourceContext.Provider value={childSource}>
          <MobileNativeChatSubagentSheetList
            key={chain[chain.length - 1]}
            history={history}
            prompt={prompt}
            rows={rows}
            fontScale={fontScale}
            available={available}
            onOpen={onOpen}
          />
        </MobileNativeChatItemSourceContext.Provider>
        {promptCard ? <View style={styles.prompt}>{promptCard}</View> : null}
      </View>
    </BottomDrawer>
  )
}

// As desktop: the drawer takes 80% of the screen, and all of a screen under 400 pt tall.
const DRAWER_SHARE = 0.8
const DRAWER_FULL_BELOW = 400

const stylesSheet = themedStyleSheet((colors) => ({
  sheet: {
    flex: 1,
    minHeight: 0,
    backgroundColor: colors.chatCanvas
  },
  // As desktop: at most half the drawer, scrolling inside the card.
  prompt: {
    flexShrink: 0,
    maxHeight: '50%',
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  }
}))
