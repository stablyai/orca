// Back-to-back background updates in a bot's chat as one row: a stack of up to 3 distinct kind
// icons (most recent on top), "N updates", the newest line and a chevron. Clicking opens the
// updates in place on a rail, where they stay until clicked again. The row is one line whatever
// arrives, and changes calmly: at most once every 1.5s, latest wins, its number fading up and its
// line crossfading, with no movement.
import { memo, useCallback, useContext, useId, useLayoutEffect, useMemo, useState } from 'react'
import { Brain, ListTodo, Notebook, Send, Wrench, Zap } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { NativeChatAutomationMark } from '../../automation-run/NativeChatAutomationMark'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
import { nativeChatBotFoldDisclosureKey } from '../disclosure/native-chat-disclosure-keys'
import { NativeChatToolRunMembers } from '../../tools/runs/NativeChatToolRunMembers'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import {
  nativeChatBotFoldCount,
  nativeChatBotFoldKey,
  botUpdateMemberIds
} from '../../conversation/slots/native-chat-bot-chat-folds'
import { NativeChatAgentMessageMark } from './NativeChatAgentMessageCard'
import { FoldedIconStack } from './NativeChatFoldedMailIcons'
import {
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
  NativeChatTimelineRightSlot
} from '../events/native-chat-timeline-row'
import {
  nativeChatBotUpdateLine,
  type NativeChatBotUpdateMark
} from '#shared/native-chat/transcript/bot-chat/native-chat-bot-update-line'
import {
  useNativeChatCalmFoldHead,
  type NativeChatBotFoldMark
} from './use-native-chat-calm-fold-head'

type FoldMember = { key: string; message: NativeChatMessage; focusable: true }
const membersByMessage = new WeakMap<NativeChatMessage, FoldMember>()

function memberOf(message: NativeChatMessage): FoldMember {
  let member = membersByMessage.get(message)
  if (!member) {
    member = { key: message.id, message, focusable: true }
    membersByMessage.set(message, member)
  }
  return member
}

const MAX_FOLD_MARKS = 3

/** Up to 3 most recent distinct update kinds, ordered oldest-to-newest so the newest sits on top. */
function foldMarks(updates: readonly NativeChatMessage[], t: Translate): NativeChatBotFoldMark[] {
  const seen = new Set<NativeChatBotUpdateMark>()
  const picked: NativeChatBotFoldMark[] = []
  for (let index = updates.length - 1; index >= 0; index -= 1) {
    const message = updates[index]!
    const kind = nativeChatBotUpdateLine(message, t).mark
    if (seen.has(kind)) {
      continue
    }
    seen.add(kind)
    picked.push({ kind, message })
    if (picked.length >= MAX_FOLD_MARKS) {
      break
    }
  }
  return picked.toReversed()
}

function UpdateMark({
  message,
  kind
}: {
  message: NativeChatMessage
  kind: NativeChatBotUpdateMark
}): React.JSX.Element {
  if (kind === 'agent' && message.from) {
    return <NativeChatAgentMessageMark message={message} from={message.from} />
  }
  switch (kind) {
    case 'automation':
      return <Zap aria-hidden className="size-3.5 text-chat-foreground-faint" />
    case 'tool':
      return <Wrench aria-hidden className="size-3.5 text-chat-foreground-faint" />
    case 'memory':
      return <Brain aria-hidden className="size-3.5 text-chat-foreground-faint" />
    case 'context':
      return <Notebook aria-hidden className="size-3.5 text-chat-foreground-faint" />
    case 'request':
      return <Send aria-hidden className="size-3.5 text-chat-foreground-faint" />
    case 'agent':
    case 'item':
      return <ListTodo aria-hidden className="size-3.5 text-chat-foreground-faint" />
    case 'slack':
    case 'telegram':
    case 'lark':
    case 'imessage':
      return <NativeChatAutomationMark mark={kind} />
  }
}

/** Apart from the open updates, so a fade ending redraws only this row. */
function BotUpdateFoldHeader({
  updates,
  arriving,
  open,
  detailsId,
  onToggle
}: {
  updates: readonly NativeChatMessage[]
  arriving: boolean
  open: boolean
  detailsId: string
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const count = useMemo(() => nativeChatBotFoldCount(updates), [updates])
  const liveMarks = useMemo(() => foldMarks(updates, t), [updates, t])
  const lineOf = useCallback(
    (message: NativeChatMessage) => {
      const { sender, line } = nativeChatBotUpdateLine(message, t)
      return arriving ? '' : sender ? `${sender}: ${line}` : line
    },
    [arriving, t]
  )
  const { head, countRef, lineRef } = useNativeChatCalmFoldHead(
    count,
    updates.at(-1)!,
    liveMarks,
    lineOf
  )
  const countText = t('components.native-chat.botFold.count', '{{count}} updates', {
    count: head.count
  })
  const lineText = lineOf(head.newest)
  const stackItems = useMemo(
    () =>
      head.marks.map((entry) => ({
        key: entry.kind,
        icon: <UpdateMark message={entry.message} kind={entry.kind} />
      })),
    [head.marks]
  )
  return (
    <div
      data-native-chat-find-skip=""
      className={`${NATIVE_CHAT_TIMELINE_ROW_CLASS} ${NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS} group/agent-row h-7 ${arriving ? 'duration-180 ease-in-out animate-in fade-in-0' : ''}`}
    >
      <button
        type="button"
        data-native-chat-bot-fold-toggle=""
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-theme-accent"
        onClick={onToggle}
      >
        <span className="sr-only">{`${countText}: ${lineText}`}</span>
      </button>
      <span
        aria-hidden
        className="pointer-events-none relative flex min-h-lh shrink-0 items-center"
      >
        <FoldedIconStack items={stackItems} unit="var(--spacing)" />
      </span>
      <span
        ref={countRef}
        key={`count:${head.count}`}
        aria-hidden
        data-native-chat-bot-fold-count=""
        className={`pointer-events-none shrink-0 whitespace-nowrap font-medium text-chat-foreground ${head.countChanged ? 'duration-120 animate-in fade-in-25 motion-reduce:animate-none' : ''}`}
      >
        {countText}
      </span>
      <span aria-hidden className="pointer-events-none relative min-w-0 grow basis-0">
        {head.previousLine ? (
          <span
            key={`old:${head.revision}`}
            className="native-chat-bot-fold-outgoing absolute inset-0 truncate motion-reduce:hidden"
          >
            {head.previousLine}
          </span>
        ) : null}
        <span
          ref={lineRef}
          key={lineText}
          data-native-chat-bot-fold-line=""
          className={`block truncate ${head.previousLine ? 'duration-240 animate-in fade-in-0 motion-reduce:animate-none' : ''}`}
        >
          {lineText}
        </span>
      </span>
      <NativeChatTimelineRightSlot kind="chevron" open={open} revealOnHover />
    </div>
  )
}

export const NativeChatBotUpdateFold = memo(function NativeChatBotUpdateFold({
  updates,
  renderUpdate,
  foldKey,
  arriving = false,
  revealedMember
}: {
  /** Oldest first; two or more. */
  updates: readonly NativeChatMessage[]
  /** One update as its own row, under the open fold. */
  renderUpdate: (message: NativeChatMessage) => React.ReactNode
  foldKey?: string
  /** Fading in over the row it replaces; its line waits, as that update still shows below. */
  arriving?: boolean
  revealedMember?: string
}): React.JSX.Element {
  const detailsId = useId()
  const disclosureKey = foldKey
    ? nativeChatBotFoldDisclosureKey(foldKey)
    : nativeChatBotFoldKey(updates)
  const { open: disclosed, setOpen } = useNativeChatDisclosure(disclosureKey, false)
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)
  const [shownMember, setShownMember] = useState<string>()
  const revealKey =
    revealedMember || shownMember
      ? updates.find((message) =>
          botUpdateMemberIds(message).includes(revealedMember ?? shownMember!)
        )?.id
      : undefined
  // A navigation request lives one layout. Keep its member mounted after landing.
  useLayoutEffect(() => {
    if (revealedMember && revealKey) {
      setShownMember(revealedMember)
      setOpen(true)
    }
  }, [revealedMember, revealKey, setOpen])
  const open = disclosed || revealKey !== undefined
  const members = useMemo(() => (open ? updates.map(memberOf) : []), [open, updates])
  const renderMember = useCallback(
    ({ message }: { message: NativeChatMessage }) => (
      <div
        tabIndex={-1}
        data-native-chat-bot-fold-member={message.id}
        className="rounded-md py-px focus-visible:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-theme-accent"
      >
        {renderUpdate(message)}
      </div>
    ),
    [renderUpdate]
  )
  return (
    <div data-native-chat-bot-fold="" className="@container/agent-row w-full">
      <BotUpdateFoldHeader
        updates={updates}
        arriving={arriving}
        open={open}
        detailsId={detailsId}
        onToggle={() => {
          // Opening by hand stops following the end, so the row stays put and opens downward.
          if (!open) {
            transcriptScroll?.readerLeavesEnd()
          } else {
            setShownMember(undefined)
          }
          setOpen(!open)
        }}
      />
      {open ? (
        <div id={detailsId}>
          <NativeChatToolRunMembers
            rows={members}
            renderRow={renderMember}
            measurementKey={disclosureKey}
            revealRowKey={revealKey}
            botUpdates
          />
        </div>
      ) : null}
    </div>
  )
})
