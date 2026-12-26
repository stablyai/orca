import { useTranslate } from '@/i18n/use-translate'

/** Two blocks, as in `ResumeInNewCliTooltipText`. */
export function CliChatResumeTooltipText(): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <span className="block">
        {t(
          'components.native-chat.resumeInNewChat.tooltipMove',
          'Moves the conversation to a new chat.'
        )}
      </span>
      <span className="block">
        {t(
          'components.native-chat.resumeInNewChat.tooltipClose',
          'If the agent is still running, this terminal closes.'
        )}
      </span>
    </>
  )
}
