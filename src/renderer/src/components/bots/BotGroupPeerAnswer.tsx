import { useId, useLayoutEffect, useRef, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import type { BotGroupSession } from './BotGroupSessionReader'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { isBotProseBlock, isQuietBotResult } from '../../../../shared/bot-quiet-result'
import type { BotGroupTurn } from '../../../../shared/bots/bot-group'
import type { NativeChatTranscriptSlot } from '../native-chat/conversation/slots/native-chat-transcript-slots'
import { useNativeChatViewState } from '../native-chat/pane/ownership/native-chat-view-memory'

/** Only offer a control for a separate, projected answer after visible prose.
 * A lone saved reply can also have the :answer ID. Never infer redundancy from length. */
export function peerAnswerWrapper(
  turn: BotGroupTurn,
  rows: readonly NativeChatTranscriptSlot[],
  findActive: boolean,
  leaveEnd?: () => void,
  items: readonly { itemId: string }[] = [],
  session?: BotGroupSession
) {
  const { reply, answer } = turn
  if (
    !answer ||
    answer.length < 300 ||
    isWebClientLocation() ||
    turn.outcome !== 'success' ||
    turn.error !== undefined ||
    turn.revoked ||
    turn.failure ||
    !reply?.trim() ||
    isQuietBotResult(reply)
  ) {
    return null
  }
  // An unrelated pending approval in a newer turn must not reflow older messages.
  if (session && (session.prompts?.length || session.hostWork?.actionablePromptIds?.length)) {
    const belongsHere = (id: string) => items.some((item) => item.itemId === id)
    if (
      session.prompts?.some((item) => belongsHere(item.itemId)) ||
      session.hostWork?.actionablePromptIds?.some(belongsHere)
    ) {
      return null
    }
  }
  const last = rows.at(-1)
  const previous = rows.at(-2)
  if (
    last?.kind !== 'message' ||
    !last.drawsMessage ||
    last.receipt ||
    last.message.role !== 'assistant' ||
    last.message.mergedInto !== undefined ||
    last.message.id !== `${turn.operationId}:answer` ||
    previous?.kind !== 'message' ||
    !previous.drawsMessage ||
    previous.receipt ||
    previous.message.mergedInto !== undefined ||
    previous.message.role !== 'assistant'
  ) {
    return null
  }
  const [block] = last.message.blocks
  if (
    last.message.blocks.length === 1 &&
    block?.type === 'text' &&
    block.text === answer &&
    // The saved reply may have been trimmed, split across blocks or shortened for history.
    previous.message.blocks.some(isBotProseBlock)
  ) {
    return {
      messageId: last.message.id,
      wrap: (body: React.JSX.Element) => (
        <BotGroupPeerAnswer turn={turn} answer={answer} findActive={findActive} leaveEnd={leaveEnd}>
          {body}
        </BotGroupPeerAnswer>
      )
    }
  }
  return null
}

function BotGroupPeerAnswer({
  turn,
  answer,
  findActive,
  leaveEnd,
  children
}: {
  turn: BotGroupTurn
  answer: string
  findActive: boolean
  leaveEnd?: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  // A later answer must never inherit a collapse, even when the turn ID is unchanged.
  const [preview, setPreview] = useNativeChatViewState<string | null>(
    `bot-group-peer-preview:${turn.operationId}`,
    null,
    16
  )
  // Keep a result in view when Find closes. Forget stale choices while the answer is mounted.
  useLayoutEffect(() => {
    if (preview !== null && (findActive || preview !== answer)) {
      setPreview(null)
    }
  }, [answer, findActive, preview, setPreview])
  const body = useRef<HTMLDivElement>(null)
  const [tall, setTall] = useState(false)
  useLayoutEffect(() => {
    const element = body.current
    if (!element) {
      return
    }
    // Only offer a preview when at least twice the clipped height is visible.
    const measure = () =>
      setTall(
        element.offsetHeight >
          10 * (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16)
      )
    measure()
    return observeElementResize(element, measure)
  }, [answer])
  const collapsed = tall && !findActive && preview === answer
  const action = collapsed
    ? t('components.native-chat.userMessage.showFull', 'Show full message')
    : t('components.native-chat.userMessage.showLess', 'Show less')
  const source = t('bots.groups.peerAnswerFrom', 'Peer reply from {{bot}}', { bot: turn.botName })
  const Icon = collapsed ? ChevronRight : ChevronDown
  return (
    <div className="min-w-0">
      {tall && !findActive ? (
        <Button
          type="button"
          data-native-chat-find-skip
          data-group-expand-answer={collapsed ? '' : undefined}
          variant="ghost-inset"
          size="xs"
          className="-ml-1.5 mb-1 max-w-full text-chat-foreground-faint"
          aria-label={`${action} · ${source}`}
          aria-expanded={!collapsed}
          aria-controls={id}
          onClick={() => {
            if (collapsed) {
              leaveEnd?.()
            }
            setPreview(collapsed ? null : answer)
          }}
        >
          <Icon aria-hidden="true" />
          <span className="max-w-[70%] shrink-0 truncate">{action}</span>
          <span aria-hidden="true">·</span>
          <span className="truncate">{source}</span>
        </Button>
      ) : null}
      <div
        id={id}
        inert={collapsed}
        className={collapsed ? 'max-h-20 overflow-hidden mask-b-from-65%' : undefined}
      >
        <div ref={body} className="flow-root">
          {children}
        </div>
      </div>
    </div>
  )
}
