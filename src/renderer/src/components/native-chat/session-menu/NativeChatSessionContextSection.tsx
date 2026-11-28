import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatContextUsageSummary } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { NativeChatContextUsageDetails } from '../usage/NativeChatContextUsageDetails'

/** "Context N%" with the provider's breakdown, or why there is none yet. */
export function NativeChatSessionContextSection({
  usage
}: {
  usage: NativeChatContextUsageSummary | null | undefined
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section data-native-chat-session-context="" className="px-3 py-2.5">
      {usage ? (
        <NativeChatContextUsageDetails
          usage={usage}
          title={t('components.native-chat.sessionMenu.contextPercent', 'Context {{percent}}%', {
            percent: String(usage.percentage)
          })}
        />
      ) : (
        <>
          <h3 className="text-sm font-medium text-foreground">
            {t('components.native-chat.contextUsage.title', 'Context')}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              'components.native-chat.sessionMenu.contextUnknown',
              'Not reported yet. The agent states it after its next response.'
            )}
          </p>
        </>
      )}
    </section>
  )
}
