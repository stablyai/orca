// The panel's Automations: the list with each row's menu, the editor page a row's Edit pushes, and
// the sheets both open, which the panel draws beside its drawer (a Chats row's Delete confirm too).
import { ScrollView, View } from 'react-native'
import { useAutomationSheet } from '../automations/AutomationSheets'
import { BotAutomationEditor } from '../automations/BotAutomationEditor'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useHostBotsEntry } from './host-bot-store'
import { MobileBotAutomationsTab } from './MobileBotAutomationsTab'
import { MobileBotTextButton } from './MobileBotTextButton'
import type { RouteBot } from './use-route-bot'

export function useBotPanelAutomations(
  props: {
    client: RpcClient | null
    routeBot: RouteBot
    hostKey: string
    online: boolean
    onNewAutomation: (() => void) | null
    onAskInChat: ((draft: string) => void) | null
    onViewRuns: ((automationId: string) => void) | null
  },
  pager: { open: (page: `automation:${string}`) => void; close: () => void },
  showToast: (message: string, durationMs?: number) => void
) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const hostBots = useHostBotsEntry(props.hostKey)
  const { present, host: sheets } = useAutomationSheet()
  const { bot, activity, activityError, activityLoading, refresh } = props.routeBot
  const rows = activity ? (
    <MobileBotAutomationsTab
      client={props.client}
      bot={bot}
      rows={activity.automations ?? null}
      waits={activity.waits}
      showToast={showToast}
      onNewAutomation={props.onNewAutomation}
      actions={{
        onEdit: (id) => pager.open(`automation:${id}`),
        onAskInChat: props.onAskInChat,
        onViewRuns: props.onViewRuns,
        present
      }}
      online={props.online}
    />
  ) : null
  const tab =
    props.online && activityError != null ? (
      <>
        <ListGroup style={styles.failed}>
          <ListRow
            title={t('bots.activity.refreshFailed', 'Couldn’t refresh automations and suggestions')}
            wrapTitle
            accessory={<MobileBotTextButton label={t('common.retry', 'Retry')} onPress={refresh} />}
          />
        </ListGroup>
        {rows}
      </>
    ) : props.online && activityLoading && !activity ? (
      <MobileStateView loading title={t('bots.activity.loading', 'Loading activity…')} />
    ) : (
      rows
    )
  const page = (automationId: string) => (
    <View style={styles.page}>
      <ScrollView
        style={styles.page}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <BotAutomationEditor
          key={automationId}
          client={props.client}
          automationId={automationId}
          bots={hostBots?.bots ?? [bot]}
          threadReplies={hostBots?.threadReplies ?? false}
          online={props.online}
          onBack={pager.close}
          onSaved={() => {
            props.routeBot.refresh()
            pager.close()
          }}
          onAskInChat={props.onAskInChat}
          present={present}
        />
      </ScrollView>
    </View>
  )
  return { tab, page, sheets, present }
}

const stylesSheet = themedStyleSheet((colors) => ({
  failed: { marginTop: spacing.lg },
  page: { flex: 1, backgroundColor: colors.sheetSurface }
}))
