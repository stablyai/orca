import { MobileNativeChatImageRowContext } from '../message-actions/mobile-native-chat-row-overlays'
import {
  sameNativeChatTurnDiff,
  type NativeChatTurnDiff
} from '../../../../../../src/shared/native-chat/tools/native-chat-turn-diffs'
import { MobileNativeChatTurnDiffRollup } from '../tool-results/MobileNativeChatTurnDiffRollup'
import {
  MobileNativeChatCardRowContext,
  useMobileNativeChatCardRow
} from '../kit/mobile-native-chat-open-cards'
import { MobileNativeChatListedTimeContext } from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatDisclosureContext } from '../viewport/mobile-native-chat-disclosure-store'
import { memo, useContext, useMemo, type ComponentProps } from 'react'
import { View, type ViewStyle } from 'react-native'
import { RowBoundary } from '../../../../components/feedback/RowBoundary'
import {
  MobileNativeChatItemSourceContext,
  MobileNativeChatRootItemSourceContext
} from './mobile-native-chat-item-read'
import { MobileNativeChatTimeStamp } from '../messages/MobileNativeChatTimeStamp'
import { MobileNativeChatMessage } from '../messages/MobileNativeChatMessage'
import { MobileNativeChatUnreadableRow } from '../messages/MobileNativeChatUnreadableRow'
import { mobileNativeChatRowIsBarOnly } from '../messages/mobile-native-chat-message-props'
import { MobileNativeChatWorkerApprovalReceipts } from '../messages/MobileNativeChatWorkerApprovalReceipts'
import { MobileModPlacedRows } from '../../mods/MobileModPlacedRows'
import { useMobileFoldedIntoBotRequest } from '../bot-cards/mobile-bot-request-folded-mail'
import { MOBILE_NATIVE_CHAT_GAP, mobileNativeChatTurnDiffGap } from './mobile-native-chat-row-gaps'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'
import { MobileNativeChatQuietTurnContext } from '../message-content/MobileNativeChatAnswerProse'
import {
  resolveMobileNativeChatRowProps,
  type MobileNativeChatRowLookups
} from './use-mobile-native-chat-row-props'
import { equalMobileNativeChatRowContent } from './mobile-native-chat-row-projection'
import { mobileNativeChatRowId } from '../viewport/mobile-native-chat-reading-place'
import type { MobileNativeChatVisualSource } from '../../visual/mobile-native-chat-visual-read'
import type { MobileNativeChatMessageDetail } from './use-mobile-native-chat-message-detail'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'

type Recovery = MobileNativeChatVisualSource & {
  load: (id: string) => Promise<void>
  details: {
    id: string
    raw: NativeChatMessage | undefined
    state: ReturnType<MobileNativeChatMessageDetail['state']>
  }[]
}
export type MobileNativeChatRowContentProps = ComponentProps<typeof MobileNativeChatMessage> & {
  scope: string
  turnDiff?: NativeChatTurnDiff
  /** The list's gap above the row. */
  rowGap?: number
  inAutomationTurn?: true
  inActingTurn?: true
  source: Recovery | null
}

const TurnDiffOutcome = memo(
  MobileNativeChatTurnDiffRollup,
  (previous, next) =>
    sameNativeChatTurnDiff(previous.diff, next.diff) &&
    previous.fontScale === next.fontScale &&
    previous.inRow === next.inRow
)

// Rows have no position:fixed descendants; isolating layout and style skips whole-transcript reflows.
const WEB_ROW_CONTAIN_STYLE: ViewStyle | undefined =
  typeof document !== 'undefined'
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: web-only CSS containment forwarded by react-native-web View
      ({ contain: 'layout style' } as ViewStyle)
    : undefined

// React's mounted content props are the sole reuse baseline.
const MobileNativeChatRowContent = memo(function MobileNativeChatRowContent({
  source,
  scope: _scope,
  turnDiff,
  rowGap,
  inAutomationTurn,
  inActingTurn,
  ...props
}: MobileNativeChatRowContentProps) {
  const value = useMemo(() => {
    if (!source) {
      return null
    }
    const details = new Map(source.details.map((detail) => [detail.id, detail]))
    return {
      client: source.client,
      sessionId: source.sessionId,
      messageDetail: {
        raw: (id: string) => details.get(id)?.raw,
        state: (id: string) => details.get(id)?.state ?? null,
        load: source.load
      }
    }
  }, [source])
  const { message } = props
  const cardRow = useMobileNativeChatCardRow(
    useContext(MobileNativeChatDisclosureContext)?.cards,
    props.rowKey ?? message.id,
    message.timestamp ?? 0
  )
  // Mail a request card already shows draws nothing, so it keeps no gap either.
  const folded = useMobileFoldedIntoBotRequest(
    message.role === 'user' || message.agentStart ? message.from : undefined
  )
  // The gap is from the row above it in the chat, so a row listed in a sheet keeps none.
  const gap = useContext(MobileNativeChatListedTimeContext) || folded ? 0 : rowGap
  // The turn's last words end on their copy and ⋯, so the turn's changes sit above those, not below.
  // A row that draws no reply (folded, or only its turn line) keeps the diff on its own.
  const diffBeforeActions =
    turnDiff !== undefined &&
    message.role === 'assistant' &&
    props.withoutMeta !== true &&
    !props.receipt &&
    !mobileNativeChatRowIsBarOnly(props) &&
    deriveNativeChatRowContent(message.blocks).hasText
  const quietTurn = useMemo(
    () => ({ inAutomationTurn: inAutomationTurn === true, inActingTurn: inActingTurn === true }),
    [inAutomationTurn, inActingTurn]
  )
  return (
    <MobileNativeChatItemSourceContext.Provider value={value}>
      {/* Always this View, so a row a new one joins keeps its mounted content. It carries the
          row's tag because the reading place reads it on the row box's direct children. */}
      <View
        style={
          gap
            ? WEB_ROW_CONTAIN_STYLE
              ? [WEB_ROW_CONTAIN_STYLE, { paddingTop: gap }]
              : { paddingTop: gap }
            : WEB_ROW_CONTAIN_STYLE
        }
        testID={mobileNativeChatRowId(props.rowKey ?? props.message.id)}
      >
        <MobileNativeChatTimeStamp fontScale={props.fontScale ?? 1} />
        <MobileNativeChatQuietTurnContext.Provider value={quietTurn}>
          <MobileNativeChatImageRowContext.Provider value={props.rowKey ?? props.message.id}>
            <MobileNativeChatCardRowContext value={cardRow}>
              <MobileNativeChatMessage
                {...props}
                foldedIntoRequest={folded}
                beforeActions={
                  diffBeforeActions ? (
                    // A card under the reply's words, a card's gap from them; copy and ⋯ keep their own.
                    <View style={{ paddingTop: MOBILE_NATIVE_CHAT_GAP.card }}>
                      <TurnDiffOutcome diff={turnDiff} fontScale={props.fontScale ?? 1} inRow />
                    </View>
                  ) : undefined
                }
              />
            </MobileNativeChatCardRowContext>
          </MobileNativeChatImageRowContext.Provider>
        </MobileNativeChatQuietTurnContext.Provider>
      </View>
      {turnDiff && !diffBeforeActions ? (
        <View
          style={{
            paddingTop: mobileNativeChatTurnDiffGap({
              message,
              hidden: (props.foldedAway === true && !props.receipt) || props.joinsWorkRun === true,
              bar: !props.turnStatus
                ? undefined
                : props.turnStatusAbove
                  ? 'above'
                  : props.turnStatusWithin
                    ? 'within'
                    : 'below',
              receipt: props.receipt !== undefined,
              workRun: props.workRun,
              actions: message.role === 'assistant' && !props.withoutMeta,
              liveReasoning: props.reasoningIsLive === true
            })
          }}
        >
          <TurnDiffOutcome diff={turnDiff} fontScale={props.fontScale ?? 1} />
        </View>
      ) : null}
    </MobileNativeChatItemSourceContext.Provider>
  )
}, equalMobileNativeChatRowContent)

export function MobileNativeChatRow({
  message,
  index,
  lookups,
  ...outer
}: Pick<
  MobileNativeChatRowContentProps,
  'scope' | 'fontScale' | 'structuredActivityUi' | 'onToggleTurn'
> & { message: NativeChatMessage; index: number; lookups: MobileNativeChatRowLookups }) {
  const current = useContext(MobileNativeChatRootItemSourceContext)
  const props = resolveMobileNativeChatRowProps(index, message, lookups)
  const members = props.workRun ?? [message]
  const detail = current?.messageDetail
  const source: Recovery | null = current
    ? {
        client: current.client,
        sessionId: current.sessionId,
        load: detail?.load ?? unavailable,
        details: members.map((member) => {
          const raw = detail?.raw(member.id)
          return {
            id: member.id,
            raw: raw?.shortened ? raw : undefined,
            state: detail?.state(member.id) ?? null
          }
        })
      }
    : null
  return (
    <>
      <RowBoundary
        of={[message, ...members]}
        fallback={
          <MobileNativeChatUnreadableRow
            rowKey={props.rowKey}
            rowGap={props.rowGap}
            fontScale={outer.fontScale ?? 1}
          />
        }
      >
        <MobileNativeChatRowContent {...props} {...outer} source={source} />
      </RowBoundary>
      <MobileNativeChatWorkerApprovalReceipts
        messageId={message.id}
        fontScale={outer.fontScale ?? 1}
      />
      <MobileModPlacedRows messageId={message.id} />
    </>
  )
}
async function unavailable(): Promise<void> {
  throw new Error('Message unavailable')
}
