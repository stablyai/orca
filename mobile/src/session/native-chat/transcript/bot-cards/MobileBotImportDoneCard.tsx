// What an import brought over (`orca bot import done`), as one line whose sheet lists each
// thing made; a card only when automations wait paused for you.
import { View } from 'react-native'
import { Zap } from 'lucide-react-native'
import type { BotImportDone } from '../../../../../../src/shared/bots/create/bot-import-cards'
import { useBotPanelOpener } from '../../../../bots/items/bot-item-open'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { CHAT_CARD_ICON } from '../kit/mobile-native-chat-card-layout'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileNativeChatCard } from '../kit/MobileNativeChatCard'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetGroups,
  MobileNativeChatSheetNote,
  useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import { NOTIFICATION_MARK } from '../kit/MobileNativeChatNotificationRow'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'
import { useMobileBotCardHost } from './mobile-bot-card-host'

type Created = BotImportDone['created'][number]

export function MobileBotImportDoneCard({
  done,
  fontScale
}: {
  done: BotImportDone
  fontScale: number
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const sheet = useMobileNativeChatDetailsSheet()
  const host = useMobileBotCardHost()
  // As the desktop: soul and memory open in the bot's Settings, where an older host has no panel to open.
  const panel = useBotPanelOpener(done.botId)
  const opener = (entry: Created): (() => void) | null => {
    const kind = entry.kind
    if (kind === 'automations') {
      return host?.openAutomations ?? null
    }
    return (kind === 'soul' || kind === 'memory') && panel
      ? () => panel.open({ settings: kind })
      : null
  }
  const title = t('chat.botCards.importDone.title', '{{name}} came over from {{app}}', {
    name: done.name,
    app: done.app
  })
  const schedules = t('chat.botCards.importDone.automations', '{{count}} automations', {
    count: done.paused,
    defaultValue_one: '{{count}} automation'
  })
  return (
    <View style={styles.stack}>
      <MobileNativeChatSettledLine label={title} onPress={sheet.show} fontScale={fontScale} />
      {done.paused ? (
        <MobileNativeChatCard
          icon={<Zap size={CHAT_CARD_ICON} color={colors.textPrimary} strokeWidth={2} />}
          title={t('chat.botCards.importDone.pausedTitle', '{{things}} paused', {
            things: schedules
          })}
          text={t(
            'chat.botCards.importDone.pausedWhy',
            'Turn them on once the old {{name}} is off.',
            { name: done.name }
          )}
          later={{
            label: t('chat.botCards.importDone.pausedTitle', '{{things}} paused', {
              things: schedules
            }),
            icon: <Zap size={NOTIFICATION_MARK} color={colors.textMuted} strokeWidth={2} />
          }}
          actions={[
            host?.openAutomations && {
              label: t('chat.botCards.importDone.openAutomations', 'Open automations'),
              onPress: host.openAutomations
            }
          ]}
          fontScale={fontScale}
        />
      ) : null}
      <MobileNativeChatDetailsSheet sheet={sheet} title={title}>
        <MobileNativeChatSheetGroups>
          <ListGroup>
            {done.created.map((entry) => {
              const open = opener(entry)
              return (
                <ListRow
                  key={`${entry.kind}:${entry.what}`}
                  title={entry.what}
                  wrapTitle
                  subtitle={entry.detail}
                  navigates={open !== null}
                  onPress={open ? () => sheet.close(open) : undefined}
                />
              )
            })}
          </ListGroup>
          <MobileNativeChatSheetNote>
            {[
              done.stayed.length
                ? t(
                    'chat.botCards.importDone.stayedUnchanged',
                    '{{things}} stayed in {{app}}, unchanged.',
                    { things: done.stayed.join(', '), app: done.app }
                  )
                : t('chat.botCards.importDone.unchanged', 'Nothing in {{app}} was changed.', {
                    app: done.app
                  }),
              !panel &&
              done.created.some((entry) => entry.kind === 'soul' || entry.kind === 'memory')
                ? t(
                    'chat.botCards.importDone.soulOnComputer',
                    'Open the soul and memory in Orca on your computer.'
                  )
                : null
            ]
              .filter(Boolean)
              .join(' ')}
          </MobileNativeChatSheetNote>
        </MobileNativeChatSheetGroups>
      </MobileNativeChatDetailsSheet>
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  stack: { gap: spacing.sm }
}))
