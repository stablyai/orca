import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'
import { toolStylesSheet, toolType } from './mobile-native-chat-tool-styles'
import type { MobileNativeChatFullToolOutput } from './use-mobile-native-chat-full-tool-output'

/** Says when a sheet shows less than the step printed: the host's cut, or only the transcript's head. */
export function MobileNativeChatStepOutputNotice({
  output,
  fontScale
}: {
  output: MobileNativeChatFullToolOutput
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(toolStylesSheet)
  const t = useMobileTranslation()
  const words = output.partial
    ? t(
        'session.nativeChatFullContent.partialOutput',
        'Showing {{shown}} of {{total}}.',
        output.partial
      )
    : output.headOnly
      ? t('chat.toolSheet.headOnly', 'Showing the start only. Reopen to load the rest.')
      : null
  return words ? <Text style={[styles.sheetSection, toolType(fontScale).meta]}>{words}</Text> : null
}

/** A subagent step's sheet: what it was asked and its answer, at the chat's own text size. */
export function MobileNativeChatSubagentStepDetail({
  prompt,
  answer,
  output,
  fontScale
}: {
  prompt: string | null
  answer: string | null
  output: MobileNativeChatFullToolOutput
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(toolStylesSheet)
  const t = useMobileTranslation()
  const prose = useNativeChatProseText(fontScale)
  const meta = toolType(fontScale).meta
  return (
    <View style={[styles.detail, styles.detailInSheet]}>
      {prompt ? (
        <>
          <Text style={[styles.sheetSection, meta]}>{t('chat.toolSheet.asked', 'Asked')}</Text>
          <MobileNativeChatMarkdown {...prose} content={prompt} tone="reply" rangeSelectable />
        </>
      ) : null}
      {answer ? (
        <>
          <Text style={[styles.sheetSection, meta]}>{t('chat.toolSheet.answer', 'Answer')}</Text>
          <MobileNativeChatMarkdown {...prose} content={answer} tone="reply" rangeSelectable />
        </>
      ) : null}
      {/* Even with no answer parsed from the head, the sheet says there is more to load. */}
      <MobileNativeChatStepOutputNotice output={output} fontScale={fontScale} />
    </View>
  )
}
