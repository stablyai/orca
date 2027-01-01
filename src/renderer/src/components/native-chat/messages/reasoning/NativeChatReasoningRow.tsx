import { useContext } from 'react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  nativeChatReasoningDisclosureKey,
  nativeChatReasoningHeadline,
  type NativeChatReasoningHeadline
} from '#shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import { NativeChatReasoningBody } from './NativeChatReasoningDisclosure'
import { NativeChatTimelineRightSlot } from '../events/native-chat-timeline-row'
import { NativeChatToolRunIcon } from '../../tools/lines/NativeChatToolIcon'
import { NativeChatShownPausesContext } from '../../conversation/turns/NativeChatLiveClock'
import { useNativeChatDisclosure } from '../disclosure/native-chat-disclosure-store'
import { useNativeChatHeightAnimation } from '../disclosure/use-native-chat-height-animation'
import {
  NativeChatReplyRevealsContext,
  useNativeChatHeldReveals
} from '../../markdown/native-chat-reply-reveals'

function translatedHeadline(
  headline: NativeChatReasoningHeadline,
  t: Translate = translate
): string {
  if (headline.kind === 'thoughtFor') {
    return t('components.native-chat.thoughtForDuration', 'Thought for {{duration}}', {
      duration: headline.duration
    })
  }
  return headline.kind === 'thought'
    ? t('components.native-chat.thought', 'Thought')
    : t('components.native-chat.reasoning', 'Reasoning')
}

/** The pause's time for its headline: the last second the live line showed, where this chat saw it. That
 *  line stands still in a hidden window, so a thought that outran it keeps its own time, unless that holds a retry. */
function pauseTimes(
  { state, timestamp, completedAt }: NativeChatMessage,
  { seconds: shownSeconds, heldUp }: { seconds?: number; heldUp?: boolean } = {}
): Pick<NativeChatMessage, 'state' | 'completedAt' | 'timestamp'> {
  const shownUntil = (timestamp ?? 0) + (shownSeconds ?? 0) * 1000
  const outran = !heldUp && completedAt !== undefined && completedAt >= shownUntil + 2000
  return shownSeconds === undefined || completedAt === undefined || outran
    ? { state, timestamp, completedAt }
    : { state, timestamp, completedAt: shownUntil }
}

export function NativeChatReasoningRow({
  thoughts,
  turnIsWorking = false
}: {
  /** One pause's thoughts, oldest first. */
  thoughts: readonly NativeChatMessage[]
  /** The row's own turn (or subagent) is still running; an open row there has not ended. */
  turnIsWorking?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const newest = thoughts.at(-1)!
  const shown = useContext(NativeChatShownPausesContext).get(newest.id)
  // Keyed like the live line, so a block opened while it streamed lands open, and windowing keeps it.
  const disclosureKey = nativeChatReasoningDisclosureKey(thoughts[0]!.id)
  const disclosure = useNativeChatDisclosure(disclosureKey, false)
  const animation = useNativeChatHeightAnimation(disclosure.open)
  // Held outside the collapsible body, so collapsing and reopening a streaming thought resumes its reveal.
  const heldReveals = useNativeChatHeldReveals(disclosureKey)
  const words = thoughts.map(({ blocks }) => deriveNativeChatRowContent(blocks).markdown)
  const markdown = words.filter((text) => /\S/.test(text)).join('\n\n')
  if (!markdown) {
    return null
  }
  const label = t('components.native-chat.reasoning', 'Reasoning')
  const headline = translatedHeadline(
    nativeChatReasoningHeadline(pauseTimes(newest, shown), { live: turnIsWorking }, t),
    t
  )

  return (
    <div className="min-w-0 text-sm text-chat-foreground-faint">
      <Collapsible open={disclosure.open} onOpenChange={disclosure.setOpen}>
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="group/timeline-row flex min-h-6 w-full min-w-0 items-center gap-1.5 rounded-md py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {headline === label ? null : <span className="sr-only">{label}: </span>}
            <NativeChatToolRunIcon iconName="brain" className="text-chat-foreground-faint" />
            <span className="min-w-0 truncate text-sm leading-relaxed text-chat-foreground-faint transition-colors group-hover/timeline-row:text-chat-foreground">
              {headline}
            </span>
            <NativeChatTimelineRightSlot
              kind="chevron"
              open={disclosure.open}
              className="ms-0 size-3.5"
            />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent animation={animation}>
          <NativeChatReplyRevealsContext.Provider value={heldReveals}>
            <NativeChatReasoningBody
              rowKey={disclosureKey}
              markdown={markdown}
              streaming={turnIsWorking && newest.state !== 'completed'}
              growing={turnIsWorking && newest.state === 'running'}
              savedRevision={newest.journalRevision}
            />
          </NativeChatReplyRevealsContext.Provider>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
