import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_OFFLINE_SKILLS_IN_WSL_COPY,
  BOT_OFFLINE_SKILLS_ON_DRIVE_COPY,
  botOfflineSkillsLines,
  type BotOfflineSkillsNotice
} from '#shared/native-chat/transcript/notices/bot-offline-skills-notice'
import { NativeChatNoticeCard } from './NativeChatNoticeCard'

export function NativeChatBotOfflineSkillsRow({
  notice
}: {
  notice: BotOfflineSkillsNotice
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <NativeChatNoticeCard
      tone="notice"
      // Each line is its own topic, so none of them is a title.
      words={{
        detail: botOfflineSkillsLines(notice, (kind, values) =>
          kind === 'inWsl'
            ? t('bots.offlineSkills.inWsl', BOT_OFFLINE_SKILLS_IN_WSL_COPY, values)
            : t('bots.offlineSkills.onDrive', BOT_OFFLINE_SKILLS_ON_DRIVE_COPY, values)
        )
      }}
    />
  )
}
