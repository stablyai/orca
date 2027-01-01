import type { Ref } from 'react'
import { View, type HostInstance } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { ArrivalFade } from '../../../../components/motion/ArrivalFade'
import { PrThreadRow } from './PrThreadRow'
import type { PendingPrPost } from './use-pending-pr-posts'

const NO_BOTS: ReadonlySet<string> = new Set()

/** New comments on their way, at the end of the list where they will stay. */
export function PrSendingComments({
  posts,
  now,
  rowRef
}: {
  posts: readonly PendingPrPost[]
  now: number
  rowRef: Ref<HostInstance>
}) {
  const t = useMobileTranslation()
  const author = t('session.queuedMessageCardRow.you', 'You')
  return posts.map(({ id, body }) => (
    <View key={id} ref={rowRef}>
      <ArrivalFade animate>
        <PrThreadRow
          group={{
            kind: 'standalone',
            comment: { id, author, authorAvatarUrl: '', body, createdAt: '', url: '' }
          }}
          timeLabel={t('session.useDiffReviewSendActions.sending', 'Sending…')}
          botAuthorOverrides={NO_BOTS}
          now={now}
        />
      </ArrivalFade>
    </View>
  ))
}
