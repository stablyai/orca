import { useState } from 'react'
import { Sparkles } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { AgentLaunchNotice } from '../../agents/presentation/AgentLaunchNotice'
import { PrTextLink } from '../review/pull-request/PrTextLink'
import type { MobileCommitFailureRecovery } from './mobile-commit-failure-recovery'
import type { MobileCommitFailureRecoveryAction } from './use-mobile-commit-failure-recovery'
import { View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { textStyles } from '../../ui/theme/tokens'
import { useUiColors } from '../../ui/theme/use-ui-colors'

type Props = {
  failure: MobileCommitFailureRecovery
  action: MobileCommitFailureRecoveryAction
}

// A failed commit as one red line, like any other error here; Fix and Details are text actions on it.
export function MobileCommitFailurePanel({ failure, action }: Props) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const detailsText = failure.error.trim()
  const summary = action.summary?.trim()

  return (
    <View className="gap-2 pt-2">
      <Text variant="footnote" tone="danger">
        {!summary
          ? t('sourceControl.commitFailurePanel.title', 'Commit failed')
          : // Most summaries already say the commit failed ("Commit failed.", "Lint failed during commit.").
            /commit/i.test(summary)
            ? summary
            : t('sourceControl.commitFailurePanel.failedWith', 'Commit failed: {{reason}}', {
                reason: summary
              })}
      </Text>
      <View className="flex-row items-center gap-2">
        <PrTextLink
          accent
          icon={Sparkles}
          label={t('sourceControl.commitFailurePanel.fix', 'Fix')}
          onPress={() => void action.launch()}
          busy={action.launching}
          disabled={action.availability !== 'available'}
        />
        {action.hasDetails && detailsText ? (
          <PrTextLink
            label={
              expanded
                ? t('sourceControl.commitFailurePanel.hideDetails', 'Hide details')
                : t('sourceControl.commitFailurePanel.details', 'Details')
            }
            onPress={() => setExpanded((current) => !current)}
          />
        ) : null}
      </View>
      {expanded && detailsText ? (
        <Text variant="mono" tone="muted" selectable>
          {detailsText}
        </Text>
      ) : null}
      <AgentLaunchNotice
        availability={action.availability}
        success={action.launchSuccess}
        error={action.launchError}
        hostUpdate={action.hostUpdate}
        warning={action.launchWarning}
        undeliveredPrompt={action.undeliveredPrompt}
        opens={action.launchOpens}
        // AgentLaunchNotice takes a text style: footnote in danger-text.
        errorStyle={{ ...textStyles.footnote, color: colors.dangerText }}
      />
    </View>
  )
}
