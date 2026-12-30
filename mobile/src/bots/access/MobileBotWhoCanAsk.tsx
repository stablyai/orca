import type { BotAccessCopyId } from '../../../../src/shared/bots/access/bot-access-copy'
import {
  botAccessAdvice,
  botStartingPermission
} from '../../../../src/shared/bots/access/bot-access-reach'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { ListRow } from '../../components/list/ListGroup'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import type { PhoneAccessBot } from './bot-access-request-copy'
import { mobileBotAccessCopy, mobileBotAccessPlace } from './mobile-bot-access-copy'

/** The end of Who can ask: Ask for approval when advised, then what they reach, in one line. */
export function MobileBotWhoCanAskEnd(props: {
  bot: PhoneAccessBot & { members: readonly { id: string; name: string }[] }
  disabled: boolean
  onAskForApproval: () => void
}) {
  const t = useMobileTranslation()
  const { bot } = props
  const { computer } = mobileBotAccessPlace(t, bot.accessHost ?? { kind: 'unknown', name: null })
  const others = bot.members.length
  const askFirst = botAccessAdvice({
    others,
    permission: botStartingPermission(bot, null),
    google: bot.google === true,
    canTurnOffGoogle: false
  }).fixes.includes('ask-for-approval')
  const reach: BotAccessCopyId = others > 0 ? 'controlBriefOnHost' : 'controlBriefIfAddedOnHost'
  const footer = mobileBotAccessCopy(t, reach, { computer })
  if (!askFirst) {
    return <SettingsNote>{footer}</SettingsNote>
  }
  return (
    <SettingsSection footer={footer}>
      <ListRow
        title={mobileBotAccessCopy(t, 'fixAsk')}
        wrapTitle
        disabled={props.disabled}
        onPress={props.onAskForApproval}
      />
    </SettingsSection>
  )
}

export function MobileAskForApprovalConfirm(props: {
  bot: PhoneAccessBot
  onCancel: () => void
  onConfirm: () => void
}) {
  const t = useMobileTranslation()
  const { agent, name } = props.bot
  return (
    <ConfirmContent
      title={mobileBotAccessCopy(t, 'fixAskConfirm')}
      message={mobileBotAccessCopy(t, agent === 'codex' ? 'fixAskDetailCodex' : 'fixAskDetail', {
        name
      })}
      confirmLabel={mobileBotAccessCopy(t, 'fixAskAction')}
      onCancel={props.onCancel}
      onConfirm={props.onConfirm}
    />
  )
}
