// Behind a tap on the setup card's words: how to do it yourself, what each step is, and what can still
// be changed. The card itself never asks any of it.
import type { ReactNode } from 'react'
import { View } from 'react-native'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import {
  MobileNativeChatDetailsSheet,
  MobileNativeChatSheetButton,
  MobileNativeChatSheetGroups,
  MobileNativeChatSheetNote,
  type useMobileNativeChatDetailsSheet
} from '../kit/MobileNativeChatDetailsSheet'
import { MobileBotCardSteps, type MobileBotCardStep } from './MobileBotCardParts'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'

export type MobileSetupSheetChoice = {
  label: string
  detail?: string
  onPress: () => void
  disabled?: boolean
  /** A way out rather than another way in. */
  destructive?: boolean
}

export function MobileSetupSheet({
  sheet,
  title,
  steps,
  choices,
  note
}: {
  sheet: ReturnType<typeof useMobileNativeChatDetailsSheet>
  title: string
  steps?: readonly MobileBotCardStep[]
  choices: readonly MobileSetupSheetChoice[]
  note?: ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const ways = choices.filter((choice) => !choice.destructive)
  const outs = choices.filter((choice) => choice.destructive)
  return (
    <MobileNativeChatDetailsSheet sheet={sheet} title={title}>
      <MobileNativeChatSheetGroups>
        {steps ? (
          <ListGroup>
            <View style={styles.steps}>
              <MobileBotCardSteps steps={steps} fontScale={1} />
            </View>
          </ListGroup>
        ) : null}
        {ways.length > 0 ? (
          <ListGroup>
            {ways.map(({ label, detail, onPress, disabled }) => (
              <ListRow
                key={label}
                title={label}
                subtitle={detail}
                disabled={disabled}
                onPress={() => sheet.close(onPress)}
              />
            ))}
          </ListGroup>
        ) : null}
        {outs.map(({ label, onPress, disabled }) => (
          <MobileNativeChatSheetButton
            key={label}
            label={label}
            destructive
            disabled={disabled}
            onPress={() => sheet.close(onPress)}
          />
        ))}
        {note ? <MobileNativeChatSheetNote>{note}</MobileNativeChatSheetNote> : null}
      </MobileNativeChatSheetGroups>
    </MobileNativeChatDetailsSheet>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  steps: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm }
}))
