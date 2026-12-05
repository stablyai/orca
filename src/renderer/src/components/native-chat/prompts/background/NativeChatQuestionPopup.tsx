import { useId } from 'react'
import { X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentJournalQuestion } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPromptResponse } from '../../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { useAppStore } from '@/store'
import { useNativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { NativeChatStructuredQuestionCard } from '../NativeChatStructuredQuestionCard'
import type { NativeChatQuestionCardLook } from '../NativeChatQuestionCardParts'

const QUESTION_LOOK: NativeChatQuestionCardLook = {
  frameClassName: 'bg-transparent',
  surfaceClassName: 'rounded-none border-0 bg-transparent bg-none shadow-none'
}

export function NativeChatQuestionPopup({
  workspaceName,
  sessionName,
  hostName,
  total,
  question,
  onGoToChat,
  onLater,
  onClose
}: {
  workspaceName: string
  sessionName: string
  hostName: string | null
  total: number
  question: {
    key: string
    questions: readonly AgentJournalQuestion[]
    submitting: boolean
    onAnswer: (response: AgentSessionPromptResponse) => void
  } | null
  onGoToChat: () => void
  onLater: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  const settings = useAppStore((state) => state.settings)
  const appearance = useNativeChatAppearanceStyle(settings)
  const closeLabel = t('components.native-chat.questionPopup.close', 'Close question popup')
  return (
    <Card
      size="notice"
      role="complementary"
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <header className="flex items-start gap-2 border-b px-3.5 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 break-words text-xs text-muted-foreground">
              {workspaceName}
            </span>
            {hostName ? (
              <Badge variant="hostContext" className="max-w-full" title={hostName}>
                <span className="truncate">{hostName}</span>
              </Badge>
            ) : null}
          </div>
          <h2 id={titleId} className="mt-0.5 break-words text-sm font-semibold">
            {sessionName}
          </h2>
        </div>
        {total > 1 ? (
          <span className="shrink-0 pt-1 text-xs text-muted-foreground tabular-nums">
            {t('components.native-chat.questionPopup.count', '1 of {{total}}', { total })}
          </span>
        ) : null}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-xs" aria-label={closeLabel} onClick={onClose}>
              <X aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {closeLabel}
          </TooltipContent>
        </Tooltip>
      </header>
      {question ? (
        <div
          className="native-chat-appearance max-h-[55dvh] overflow-y-auto scrollbar-sleek"
          style={appearance}
        >
          <NativeChatStructuredQuestionCard
            key={question.key}
            questions={question.questions}
            onAnswer={question.onAnswer}
            shouldFocus={false}
            isSubmitting={question.submitting}
            look={QUESTION_LOOK}
          />
        </div>
      ) : (
        <p className="px-3.5 py-4 text-sm text-muted-foreground" role="status">
          {t('components.native-chat.questionPopup.loading', 'Loading question…')}
        </p>
      )}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t px-3.5 py-2">
        <Button size="sm" variant="ghost" onClick={onGoToChat}>
          {t('components.native-chat.questionPopup.goToChat', 'Go to chat')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onLater}>
          {t('components.native-chat.questionPopup.later', 'Later')}
        </Button>
      </footer>
    </Card>
  )
}
