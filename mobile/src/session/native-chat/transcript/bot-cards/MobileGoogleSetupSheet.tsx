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
  /** It opens something over the chat, which waits for this sheet to go. */
  afterClose?: boolean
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
  // An answer goes out on the tap: the card can be gone before the sheet has closed.
  const press =
    ({ onPress, afterClose }: MobileSetupSheetChoice) =>
    (): void => {
      if (afterClose) {
        sheet.close(onPress)
      } else {
        onPress()
        sheet.close()
      }
    }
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
            {ways.map((way) => (
              <ListRow
                key={way.label}
                title={way.label}
                subtitle={way.detail}
                disabled={way.disabled}
                onPress={press(way)}
              />
            ))}
          </ListGroup>
        ) : null}
        {outs.map((out) => (
          <MobileNativeChatSheetButton
            key={out.label}
            label={out.label}
            destructive
            disabled={out.disabled}
            onPress={press(out)}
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
