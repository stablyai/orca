import { Text, type StyleProp, type TextStyle } from 'react-native'
import { MobileErrorLine } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

// Git's own output, whose useful part is often its last lines ("hint: …").
const GIT_OUTPUT = /^(fatal:|error:|hint:|remote:|To |! \[)/m

/** Why a source control read or action failed: Git's words stay in view under a plain line, other raw text folds away. */
export function SourceControlErrorText({
  error,
  style
}: {
  error: string
  style: StyleProp<TextStyle>
}) {
  const t = useMobileTranslation()
  if (!GIT_OUTPUT.test(error)) {
    return <MobileErrorLine error={error} style={style} anyLength />
  }
  return (
    <>
      <Text style={style}>
        {t('sourceControl.runners.actionFailed', 'Source control action failed')}
      </Text>
      <Text style={style} selectable>
        {error}
      </Text>
    </>
  )
}
