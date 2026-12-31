// A connector setup's last page, the desktop's ConnectorTryIt: how to ask the bot, ready to copy, then Done.
import type { ReactNode } from 'react'
import { BOT_CONNECTOR_NAMES } from '../../../../src/shared/bots/create/bot-templates'
import { ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileCopyFeedback } from '../../platform/clipboard/use-mobile-copy-feedback'
import { SettingsSection } from '../../settings/settings-screen-frame'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { CopyIcon } from '../../components/code-presentation/CopyIcon'
import { failToast } from '../../components/feedback/fail-toast'

export function MobileConnectorTryIt(props: {
  /** Titled as the connector's own page, which Done opens. */
  connector: 'slack' | 'github' | 'linear'
  /** The desktop's done title, e.g. "Ada is on GitHub". */
  subtitle: string
  heading: string
  /** What to write; `copy` lands on the clipboard, none where pasting can't ask. */
  prompt: { text: string; copy?: string }
  footer?: string
  /** Rows after the prompt, e.g. Slack's Message it in Slack. */
  more?: ReactNode
  banner: ReactNode
  showToast: (message: string) => void
  /** Also what Back does: the setup's own back claim calls it. */
  onDone: () => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { copyText, copiedText, copiedLabel, copyAnnouncement } = useMobileCopyFeedback()
  const { prompt, showToast } = props
  const copy = prompt.copy
  const copied = copy !== undefined && copiedText === copy
  return (
    <>
      {copyAnnouncement}
      <SheetHeader
        title={BOT_CONNECTOR_NAMES[props.connector]}
        subtitle={props.subtitle}
        trailing={{ label: t('common.done', 'Done'), symbol: 'check', onPress: props.onDone }}
      />
      {props.banner}
      <SettingsSection first title={props.heading} footer={props.footer}>
        <ListRow
          title={prompt.text}
          wrapTitle
          accessory={
            copy ? <CopyIcon copied={copied} size={17} color={colors.textSecondary} /> : undefined
          }
          accessibilityLabel={
            copied
              ? copiedLabel
              : copy
                ? t('bots.setup.copyHowToAsk', 'Copy {{text}}', { text: copy })
                : undefined
          }
          onPress={
            copy
              ? () =>
                  void copyText(copy, () =>
                    failToast(showToast, t('bots.settings.copyFailed', 'Couldn’t copy'))
                  )
              : undefined
          }
        />
        {props.more}
      </SettingsSection>
    </>
  )
}
