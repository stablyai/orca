import { View } from 'react-native'
import { Plus } from 'lucide-react-native'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import {
  LIST_FACE_INSET,
  LIST_FACE_SLOT,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { botImportPickDetail, pickKey, type ImportPick } from './bot-import-picks'

// A 32 slot with the app's mark in it, so names sit on the sheet's face edge.
const TILE = LIST_FACE_SLOT
const APP_MARK = 24

/** The bots other apps keep on the computer, then Another app. */
export function MobileBotImportPickList({
  picks,
  loading,
  hostLabel,
  pickedKey,
  onPick,
  onOtherApp
}: {
  picks: readonly ImportPick[]
  loading: boolean
  hostLabel: string
  pickedKey: string | null
  onPick: (key: string) => void
  onOtherApp: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  return (
    <>
      <SectionHeader
        title={t('bots.import.bringOver', 'Bring over')}
        trailing={
          loading
            ? t('bots.import.lookingOn', 'Looking on {{host}}…', { host: hostLabel })
            : t('bots.import.foundOn', '{{count}} found on {{host}}', {
                count: picks.length,
                host: hostLabel
              })
        }
      />
      <ListGroup separatorInset={LIST_FACE_INSET}>
        {picks.map((entry) => {
          const key = pickKey(entry)
          return (
            <ListRow
              key={key}
              // The app it comes from, so OpenClaw and Hermes bots tell apart at a glance.
              leading={
                <View style={styles.tile}>
                  <MobileAgentIcon agentId={entry.source.app} size={APP_MARK} />
                </View>
              }
              title={entry.bot.name}
              emphasis="content"
              subtitle={botImportPickDetail(entry, t)}
              selected={key === pickedKey}
              onPress={() => onPick(key)}
            />
          )
        })}
        <ListRow
          key="other-app"
          leading={
            <View style={[styles.tile, styles.dashed]}>
              <Plus size={14} color={colors.textMuted} />
            </View>
          }
          title={t('bots.import.otherApp', 'Another app…')}
          navigates
          onPress={onOtherApp}
        />
      </ListGroup>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  tile: {
    width: TILE,
    height: TILE,
    borderRadius: radii.tile,
    alignItems: 'center',
    justifyContent: 'center'
  },
  dashed: { borderWidth: 1, borderStyle: 'dashed', borderColor: colors.borderSubtle }
}))
