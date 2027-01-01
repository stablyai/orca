import { useContext, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  NATIVE_CHAT_TIMELINE_ROW_CLASS,
  NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS
} from '../events/native-chat-timeline-row'
import type { NativeChatFoldSection } from '../../conversation/slots/native-chat-fold-sections'
import type { NativeChatMessageSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'

function describeSection(
  { expanded, messages, toolSteps, toolResults, otherSteps }: NativeChatFoldSection,
  t: Translate
) {
  const counts: string[] = []
  if (messages) {
    counts.push(
      t('components.native-chat.fold.messages', '{{count}} messages', {
        count: messages,
        defaultValue_one: '{{count}} message'
      })
    )
  }
  if (toolSteps) {
    counts.push(
      t('components.native-chat.tool.callCount', '{{count}} tool calls', {
        count: toolSteps,
        defaultValue_one: '{{count}} tool call'
      })
    )
  }
  if (!toolSteps && toolResults) {
    counts.push(
      t('components.native-chat.fold.toolResults', '{{count}} tool results', {
        count: toolResults,
        defaultValue_one: '{{count}} tool result'
      })
    )
  }
  if (otherSteps) {
    counts.push(
      t('components.native-chat.fold.steps', '{{count}} steps', {
        count: otherSteps,
        defaultValue_one: '{{count}} step'
      })
    )
  }
  const items = counts.join(' · ')
  return expanded
    ? t('components.native-chat.fold.hide', 'Hide {{items}}', { items })
    : t('components.native-chat.fold.show', 'Show {{items}}', { items })
}

function NativeChatFoldMarker({
  section,
  onToggle,
  end = false
}: {
  section: NativeChatFoldSection
  onToggle: () => void
  end?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const scroll = useContext(NativeChatTranscriptScrollContext)
  const { expanded } = section
  const Icon = end ? ChevronUp : expanded ? ChevronDown : ChevronRight
  return (
    <button
      type="button"
      className={cn(
        NATIVE_CHAT_TIMELINE_ROW_CLASS,
        NATIVE_CHAT_TIMELINE_ROW_INTERACTIVE_CLASS,
        'gap-1 text-start hover:text-chat-foreground-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
      )}
      data-native-chat-find-skip=""
      data-native-chat-fold={end ? 'end' : 'start'}
      aria-expanded={expanded}
      onClick={() => {
        if (!expanded) {
          scroll?.readerLeavesEnd()
        }
        onToggle()
      }}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span>
        {end
          ? t('components.native-chat.fold.collapse', 'Collapse section')
          : describeSection(section, t)}
        {!end && section.afterSteer && (
          <span className="text-chat-foreground">
            {' '}
            · {t('components.native-chat.fold.afterSteer', 'Includes a reply after your message')}
          </span>
        )}
      </span>
    </button>
  )
}

export function NativeChatFoldSectionRow({
  section,
  slot,
  onToggle,
  children
}: {
  section: NativeChatFoldSection
  slot: Pick<NativeChatMessageSlot, 'startsSection' | 'endsSection'>
  onToggle: () => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex flex-col gap-2',
        section.expanded && 'ms-1.5 border-s-2 border-border ps-3',
        !slot.startsSection && '-mt-2 pt-2',
        !slot.endsSection && '-mb-2 pb-2'
      )}
    >
      {slot.startsSection && <NativeChatFoldMarker section={section} onToggle={onToggle} />}
      {children}
      {section.expanded && slot.endsSection && (
        <NativeChatFoldMarker section={section} onToggle={onToggle} end />
      )}
    </div>
  )
}
