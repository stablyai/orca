import { useContext } from 'react'
import { Text } from 'react-native'
import {
  AUTOMATION_RESULT_NOTE_COPY as COPY,
  automationResultWords,
  sentPostLine,
  type AutomationResultNote
} from '../../../../../src/shared/bots/automations/bot-automation-result-note'
import { automationResultMark } from '../../../../../src/shared/automations/automation-chat-row'
import { sayAutomationRunEnglish as say } from '../../../../../src/shared/automations/automation-run-row-words'
import { MobileNativeChatMarkdown } from './message-content/MobileNativeChatMarkdown'
import { useNativeChatProseText } from '../preferences/native-chat-text-settings'
import { spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { scaledType } from './messages/mobile-native-chat-message-styles'
import { MobileAutomationRowFrame } from './MobileAutomationRowFrame'
import { mobileNativeChatFirstLine } from './kit/mobile-native-chat-first-line'
import {
  MobileNativeChatItemSourceContext,
  MobileNativeChatRootItemSourceContext
} from './projection/mobile-native-chat-item-read'
import { useMobileNativeChatVisualRenderer } from '../visual/MobileNativeChatVisual'
import { useMobileNativeChatVisualSource } from '../visual/mobile-native-chat-visual-read'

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
  // A post sent here is done, as a finished run is.
  const finished = note.outcome !== 'couldNotFinish'
  const label = note.trigger === 'schedule' ? say('scheduled') : say('event')
  const said =
    note.outcome === 'sentHere'
      ? sentPostLine(note).replace(/\s*:$/, '')
      : mobileNativeChatFirstLine(automationResultWords(note))
  // What it said, once it finished; else its trigger and how it stood.
  const preview = finished ? said || say('finished') : [label, say('couldNotFinish')].join(' · ')
  return (
    <MobileAutomationRowFrame
      testID="automation-result-row"
      mark={automationResultMark(note)}
      state={finished ? undefined : 'unfinished'}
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
  const rowSource = useContext(MobileNativeChatItemSourceContext)
  // Runs grouped in one sheet are drawn outside any row.
  const rootSource = useContext(MobileNativeChatRootItemSourceContext)
  const client = (rowSource ?? rootSource)?.client ?? null
  // The pages are in the run's own chat, not the one shown.
  const renderVisual =
    useMobileNativeChatVisualRenderer(
      useMobileNativeChatVisualSource(client, note.sessionId ?? null)
    ) ?? undefined
  return (
    <>
      <MobileNativeChatMarkdown
        content={renderVisual ? (note.resultWithPages ?? note.result) : note.result}
        renderVisual={note.resultWithPages === undefined ? undefined : renderVisual}
        rangeSelectable
        {...prose}
      />
      {note.untold ? null : (
        <Text style={[styles.caption, scaledType(typography.metaSize, fontScale, 4)]}>
          {(note.readWith !== undefined
            ? COPY.read
            : cleared
              ? COPY.cleared
              : COPY.notRead
          ).replace('{{name}}', note.botName)}
        </Text>
      )}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  caption: {
    marginTop: spacing.xs,
    color: colors.textMuted
  }
}))
