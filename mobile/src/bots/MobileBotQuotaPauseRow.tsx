import { useState } from 'react'
import { Text, View } from 'react-native'
import {
  BotQuotaPausePercentSchema,
  DEFAULT_BOT_QUOTA_PAUSE_PERCENT
} from '../../../src/shared/bot-types'
import { BOTS_QUOTA_PAUSE_PERCENT_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import type { BotUpdateParams } from '../../../src/shared/rpc-contract/bots-params'
import { FieldTextInput } from '../components/composer-input/FieldTextInput'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import type { SheetBot } from './bot-sheet-operations'

export function MobileBotQuotaPauseRow({
  bot,
  locked,
  save
}: {
  bot: SheetBot
  locked: boolean
  save: (updates: BotUpdateParams['updates']) => Promise<boolean>
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const supportsPercent = useRouteCapability(BOTS_QUOTA_PAUSE_PERCENT_CAPABILITY)
  const [draft, setDraft] = useState<string | null>(null)
  const percent = bot.quotaPausePercent ?? DEFAULT_BOT_QUOTA_PAUSE_PERCENT
  const invalid = draft !== null && !BotQuotaPausePercentSchema.safeParse(Number(draft)).success
  const title = supportsPercent
    ? t('bots.quotaPause.title', 'Pause on low quota')
    : t('bots.quotaPauseLabel', 'Pause below 1% remaining quota')
  return (
    <ListRow
      title={title}
      wrapTitle
      subtitle={
        invalid ? t('bots.quotaPause.invalid', 'Enter a whole number from 1 to 100.') : undefined
      }
      accessory={
        <View style={styles.controls}>
          {supportsPercent && (
            <>
              <FieldTextInput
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
                  if (!locked && draft !== null && result.success && result.data !== percent) {
                    void save({ quotaPausePercent: result.data })
                  }
                  setDraft(null)
                }}
              />
              <Text style={styles.unit}>%</Text>
            </>
          )}
          <MobileSwitch
            value={bot.quotaPauseEnabled !== false}
            disabled={locked}
            accessibilityLabel={title}
            onValueChange={(quotaPauseEnabled) => void save({ quotaPauseEnabled })}
          />
        </View>
      }
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  controls: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  input: { width: 48, textAlign: 'center', color: colors.textPrimary },
  unit: { color: colors.textMuted }
}))
