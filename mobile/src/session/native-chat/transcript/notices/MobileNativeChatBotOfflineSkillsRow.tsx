import { Info } from 'lucide-react-native'
import {
  botOfflineSkillsLines,
  type BotOfflineSkillsNotice
} from '../../../../../../src/shared/native-chat/transcript/notices/bot-offline-skills-notice'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatNoticeCard } from './MobileNativeChatNoticeCard'

export function MobileNativeChatBotOfflineSkillsRow({
  notice,
  fontScale
}: {
  notice: BotOfflineSkillsNotice
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const text = botOfflineSkillsLines(notice, (kind, values) =>
    kind === 'inWsl'
      ? t(
          'chat.notice.botOfflineSkillsInWsl',
          'Skills not loaded from offline WSL projects: {{projects}}. To use them, copy their skill folders into {{bot}}’s own skills in its settings on the computer.',
          values
        )
      : t(
          'chat.notice.botOfflineSkillsOnDrive',
          'Skills not loaded from offline projects on a Windows drive: {{projects}}. See each project in the sidebar on the computer for how to open it, then start a new chat.',
          values
        )
  )
  return <MobileNativeChatNoticeCard icon={Info} tone="neutral" text={text} fontScale={fontScale} />
}
