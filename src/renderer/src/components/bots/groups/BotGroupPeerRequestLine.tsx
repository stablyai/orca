import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import { botGroupPeerLine } from '../../../../../shared/bots/groups/bot-group-peer-line'

/** A bot-to-bot hand-off: who asked whom, or whose reply the asker read, between the owner's messages. */
export function BotGroupPeerRequestLine({
  message
}: {
  message: BotGroupMessage
}): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  if (message.orchestrationStep) {
    const step = message.orchestrationStep
    const label =
      step.role === 'synthesize'
        ? t(
            'bots.groups.orchestration.stepSynthesize',
            'Final synthesis · Stage {{current}}/{{total}}',
            {
              current: step.stageIndex + 1,
              total: step.stageCount
            }
          )
        : step.parallelCount && step.parallelCount > 1
          ? t(
              'bots.groups.orchestration.stepParallel',
              'Stage {{current}}/{{total}} · {{title}} ({{count}} parallel)',
              {
                current: step.stageIndex + 1,
                total: step.stageCount,
                title: step.stageTitle,
                count: step.parallelCount
              }
            )
          : t('bots.groups.orchestration.stepSerial', 'Stage {{current}}/{{total}} · {{title}}', {
              current: step.stageIndex + 1,
              total: step.stageCount,
              title: step.stageTitle
            })
    return (
      <p data-group-peer-request className="text-center text-xs text-chat-foreground-faint">
        {label}
      </p>
    )
  }
  const line = botGroupPeerLine(message)
  if (!line) {
    return null
  }
  return (
    <p data-group-peer-request className="text-center text-xs text-chat-foreground-faint">
      {line.kind === 'asked'
        ? t('bots.groups.peerAsked', '{{from}} asked {{to}}', line)
        : line.kind === 'told'
          ? t('bots.groups.peerTold', '{{from}} told {{to}}', line)
          : line.kind === 'read'
            ? t('bots.groups.peerReplyRead', "{{reader}} read {{peer}}'s reply", line)
            : line.kind === 'items'
              ? t('bots.groups.peerReadItems', '{{bot}} read an update to its items', line)
              : t(
                  'bots.groups.handoffsPaused',
                  'Paused after {{count}} hand-offs. Reply to continue.',
                  line
                )}
    </p>
  )
}
