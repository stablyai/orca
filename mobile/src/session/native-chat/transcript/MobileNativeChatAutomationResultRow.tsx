import { Text } from 'react-native'
import {
  AUTOMATION_RESULT_NOTE_COPY as COPY,
  type AutomationResultNote
} from '../../../../../src/shared/bots/bot-automation-result-note'
import type { AutomationRowMark } from '../../../../../src/shared/automations/automation-chat-row'
import { sayAutomationRunEnglish as say } from '../../../../../src/shared/automations/automation-run-row-words'
import { MobileNativeChatMarkdown } from './message-content/MobileNativeChatMarkdown'
import { useNativeChatProseText } from '../preferences/native-chat-text-settings'
import { spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { scaledType } from './messages/mobile-native-chat-message-styles'
import { MobileAutomationRowFrame } from './MobileAutomationRowFrame'
import { mobileNativeChatFirstLine } from './kit/mobile-native-chat-first-line'

/** An automation run's result in its bot's Chat, as its row; opens into the result. */
export function MobileNativeChatAutomationResultRow({
  note,
  cleared = false,
  fontScale
}: {
  note: AutomationResultNote
  /** A later /clear left it unread for good. */
  cleared?: boolean
  fontScale: number
}): React.JSX.Element {
  const finished = note.outcome === 'finished'
  const mark: AutomationRowMark = note.trigger === 'schedule' ? 'schedule' : 'event'
  const label = note.trigger === 'schedule' ? say('scheduled') : say('event')
  const said = mobileNativeChatFirstLine(note.result)
  // What it said leads once it finished; else how it stood.
  // The badge says how it came out, so the line says what it did.
  const preview = finished ? said || say('finished') : [label, say('couldNotFinish')].join(' · ')
  return (
    <MobileAutomationRowFrame
      testID="automation-result-row"
      mark={mark}
      state={finished ? 'ran' : 'unfinished'}
      name={note.automationName}
      preview={preview}
      timestamp={note.at}
      fontScale={fontScale}
      details={
        <MobileAutomationResultDetails note={note} cleared={cleared} fontScale={fontScale} />
      }
    />
  )
}

/** What a run said, and whether its bot has read it yet. */
export function MobileAutomationResultDetails({
  note,
  cleared = false,
  fontScale
}: {
  note: AutomationResultNote
  cleared?: boolean
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const prose = useNativeChatProseText(fontScale)
  return (
    <>
      <MobileNativeChatMarkdown content={note.result} rangeSelectable {...prose} />
      <Text style={[styles.caption, scaledType(typography.metaSize, fontScale, 4)]}>
        {(note.readWith !== undefined ? COPY.read : cleared ? COPY.cleared : COPY.notRead).replace(
          '{{name}}',
          note.botName
        )}
      </Text>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  caption: {
    marginTop: spacing.xs,
    color: colors.textMuted
  }
}))
