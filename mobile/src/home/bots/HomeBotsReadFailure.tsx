import { useQueryClient } from '@tanstack/react-query'
import { CircleAlert } from 'lucide-react-native'
import { useState } from 'react'
import { joinHostNames } from '../../bots/links/bot-link-copy'
import { pairedHostIdOfBotsKey } from '../../bots/core/host-bots-read'
import { MobileBotTextButton } from '../../bots/core/MobileBotTextButton'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import type { Translate } from '../../i18n/mobile-i18n'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { hostScopeKey } from '../../query/host-query-key'
import { spacing } from '../../theme/mobile-theme'
import type { HomeBotsUnavailable } from './home-bot-rows'
import { homeBotsQuery } from './home-bots-query'

function failureMessage(failures: readonly HomeBotsUnavailable[], t: Translate, locale: string) {
  const lines = []
  for (const reason of ['failed', 'discovery'] as const) {
    const labels = failures.filter((entry) => entry.reason === reason).map((entry) => entry.label)
    if (labels.length === 0) {
      continue
    }
    const host =
      labels.length > 3
        ? t('bots.firstScreen.namesMore', '{{names}} and {{count}} more', {
            names: labels.slice(0, 2).join(', '),
            count: labels.length - 2
          })
        : joinHostNames(t, labels, locale)
    lines.push(
      reason === 'discovery'
        ? t('home.bots.discoveryFailed', 'Couldn’t load the servers on {{host}}.', { host })
        : t('home.bots.readFailed', 'Couldn’t load bots on {{host}}.', { host })
    )
  }
  return lines.join('\n')
}

export function HomeBotsReadFailure(props: {
  failures: readonly HomeBotsUnavailable[]
  inline?: boolean
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  const client = useQueryClient()
  const [retrying, setRetrying] = useState(false)
  const message = failureMessage(props.failures, t, intlLocaleFor(useMobileUiLocale()))
  const retry = () => {
    setRetrying(true)
    // A paired computer and all its servers share one Home read.
    const hosts = new Set(props.failures.map(({ key }) => pairedHostIdOfBotsKey(key) ?? key))
    void Promise.all(
      [...hosts].map((hostId) =>
        client.refetchQueries(
          { queryKey: [...hostScopeKey(hostId), homeBotsQuery.family], type: 'active' },
          { cancelRefetch: false, throwOnError: false }
        )
      )
    ).finally(() => setRetrying(false))
  }
  const label = t('common.retry', 'Retry')
  if (props.inline) {
    return (
      <ListGroup style={{ marginTop: spacing.md }}>
        <ListRow
          title={message}
          wrapTitle
          accessory={<MobileBotTextButton label={label} onPress={retry} disabled={retrying} />}
        />
      </ListGroup>
    )
  }
  return retrying ? (
    <MobileStateView
      loading
      title={t('home.bots.loading', 'Loading bots…')}
      bottomInset={props.bottomInset}
    />
  ) : (
    <MobileStateView
      icon={CircleAlert}
      title={t('home.bots.unavailable', 'Bots unavailable')}
      message={message}
      action={{ label, onPress: retry }}
      bottomInset={props.bottomInset}
    />
  )
}
