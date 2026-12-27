import { Info } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_OFFLINE_SKILLS_IN_WSL_COPY,
  BOT_OFFLINE_SKILLS_ON_DRIVE_COPY,
  botOfflineSkillsLines,
  type BotOfflineSkillsNotice
} from '../../../../../../shared/native-chat/transcript/notices/bot-offline-skills-notice'

export function NativeChatBotOfflineSkillsRow({
  notice
}: {
  notice: BotOfflineSkillsNotice
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="rounded-md border border-border bg-muted/20 p-3 text-sm text-chat-foreground-faint">
      <div className="flex items-start gap-2">
        <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">
          {botOfflineSkillsLines(notice, (kind, values) =>
            kind === 'inWsl'
              ? t('bots.offlineSkills.inWsl', BOT_OFFLINE_SKILLS_IN_WSL_COPY, values)
              : t('bots.offlineSkills.onDrive', BOT_OFFLINE_SKILLS_ON_DRIVE_COPY, values)
          )}
        </p>
      </div>
    </div>
  )
}
