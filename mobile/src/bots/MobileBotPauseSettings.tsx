import { useEffect, useRef, useState } from 'react'
import { Text, View, type TextInputInstance } from 'react-native'
import type { BotUpdateParams } from '../../../src/shared/rpc-contract/bots-params'
import { BOTS_QUOTA_PAUSE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import {
  BotQuotaPausePercentSchema,
  DEFAULT_BOT_QUOTA_PAUSE_PERCENT
} from '../../../src/shared/bots/bot-quota-pause-settings'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SwitchRow } from '../host-screen/workspace-options/workspace-option-rows'
import { ListRow } from '../components/list/ListGroup'
import { FieldTextInput } from '../components/composer-input/FieldTextInput'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { spacing } from '../theme/mobile-theme'
import { MobileBotTextButton } from './MobileBotTextButton'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botQuotaRead, type SheetBot } from './bot-sheet-operations'

export function MobileBotPauseSettings({
  bot,
  client,
  locked,
  save
}: {
  bot: SheetBot
  client: RpcClient | null
  locked: boolean
  save: (updates: BotUpdateParams['updates']) => Promise<boolean>
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const hasQuota = useRouteCapability(BOTS_QUOTA_PAUSE_RUNTIME_CAPABILITY)
  const [readable, setReadable] = useState(false)
  const { id, agent, launch, quotaPauseEnabled } = bot
  useEffect(() => {
    setReadable(false)
    if (!client || !hasQuota) {
      return
    }
    let current = true
    void botQuotaRead
      .request(client, { botId: id }, { failWhenDisconnected: true })
      .then((reply) => botQuotaRead.interpret(reply).readable)
      .catch(() => false)
      .then((value) => {
        if (current) {
          setReadable(value)
        }
      })
    return () => {
      current = false
    }
  }, [client, hasQuota, id, agent, launch?.model, quotaPauseEnabled])
  const [draft, setDraft] = useState<string | null>(null)
  const [requestedAt, setRequestedAt] = useState<number | null>(null)
  const input = useRef<TextInputInstance>(null)
  const cause = bot.quotaPauseCause
  const enabled = bot.quotaPauseEnabled !== false
  const percent = bot.quotaPausePercent ?? DEFAULT_BOT_QUOTA_PAUSE_PERCENT
  const invalid = draft !== null && !BotQuotaPausePercentSchema.safeParse(Number(draft)).success
  const title = t('bots.quotaPause.title', 'Pause on low quota')
  return (
    <>
      <SwitchRow
        label={t('bots.settings.active', 'Active')}
        detail={t('bots.settings.activeDetail', 'Answers messages and runs automations.')}
        value={!bot.paused}
        disabled={locked}
        onChange={(active) => {
          if (active && bot.paused && enabled && cause) {
            setRequestedAt(cause.at)
          } else {
            void save({ paused: !active })
          }
        }}
      />
      {hasQuota ? (
        <ListRow
          title={title}
          wrapTitle
          subtitle={
            invalid
              ? t('bots.quotaPause.invalid', 'Enter a whole number from 1 to 100.')
              : readable && client
                ? undefined
                : t(
                    'bots.quotaPause.unavailable',
                    'The host couldn’t verify this bot’s quota. Auto-pause is inactive.'
                  )
          }
          subtitleLines={0}
          accessory={
            <View style={styles.controls}>
              <FieldTextInput
                ref={input}
                style={styles.input}
                accessibilityLabel={t('bots.quotaPause.percent', 'Remaining quota threshold (%)')}
                keyboardType="number-pad"
                returnKeyType="done"
                selectTextOnFocus
                editable={!locked}
                value={draft ?? String(percent)}
                onChangeText={setDraft}
                onEndEditing={({ nativeEvent }) => {
                  const result = BotQuotaPausePercentSchema.safeParse(Number(nativeEvent.text))
                  if (result.success) {
                    if (result.data !== percent) {
                      void save({ quotaPausePercent: result.data })
                    }
                    setDraft(null)
                  }
                }}
              />
              <Text style={styles.unit}>%</Text>
              {enabled && (!readable || !client) ? (
                <MobileBotTextButton
                  label={t('bots.quotaPause.turnOff', 'Turn off auto-pause')}
                  disabled={locked}
                  onPress={() => void save({ quotaPauseEnabled: false })}
                />
              ) : (
                <MobileSwitch
                  value={enabled}
                  disabled={locked}
                  accessibilityLabel={title}
                  onValueChange={(on) => void save({ quotaPauseEnabled: on })}
                />
              )}
            </View>
          }
        />
      ) : null}
      {cause && bot.paused ? (
        <ActionSheetModal
          visible={requestedAt === cause.at}
          onClose={() => setRequestedAt(null)}
          title={t('bots.quotaResume.title', 'Resume {{name}}?', { name: bot.name })}
          message={t(
            'bots.quotaResume.description',
            'Remaining quota fell below {{percent}}% when this bot paused. It may pause again if quota is still below its current threshold.',
            { percent: cause.percent }
          )}
          cancelLabel={t('common.cancel', 'Cancel')}
          actions={[
            {
              label: t('bots.quotaResume.adjust', 'Adjust threshold…'),
              closeBeforePress: true,
              onPress: () => input.current?.focus()
            },
            {
              label: t('bots.quotaResume.disableAndResume', 'Turn off auto-pause and resume'),
              disabled: locked,
              onPress: () =>
                void save({ paused: false, resumeQuotaPauseAt: cause.at, quotaPauseEnabled: false })
            },
            {
              label: t('bots.quotaResume.resume', 'Resume'),
              disabled: locked,
              onPress: () => void save({ paused: false, resumeQuotaPauseAt: cause.at })
            }
          ]}
        />
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  controls: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  input: { width: 48, textAlign: 'center', color: colors.textPrimary },
  unit: { color: colors.textMuted }
}))
