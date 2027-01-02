// Settings' View original, for an agent made from a copy link: whose copy it is and when, and the original it was
// made from, read-only while the link still serves it. The desktop's BotSharedFromLine.
import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { reviewFlagSpots } from '../../../../src/shared/bots/sharing/bot-share-review-files'
import { ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { isHostNotConnectedError } from '../../query/host-query-errors'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneBot } from '../core/host-bots-operations'
import { pairedHostIdOfBotsKey } from '../core/host-bots-read'
import { useMobileTeamSharingOffered } from '../shared-agents/use-shared-agent-views'
import { BotHostConnectedContext } from '../panel/bot-host-connected'
import type { SettingsFeature, SettingsRootPage } from '../settings/MobileBotSettingsRoot'
import { botShareErrorMessage } from './bot-share-copy'
import { reviewPhoneBotShare, type PhoneShareReview } from './bot-share-receive-operations'
import { MobileBotShareReviewOverview } from './MobileBotShareReview'
import { MobileBotShareReviewPage } from './MobileBotShareReviewPages'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { PushLevels } from '../../components/bottom-drawer/BottomDrawer'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'
import {
  botShareReviewPageTitle,
  type BotShareReviewPage
} from '#shared/bots/sharing/bot-share-review-pages'

type SharedFrom = NonNullable<PhoneBot['sharedFrom']>

export function useBotSharedFromSettings(
  settings: {
    client: RpcClient | null
    routeBot: { bot: PhoneBot; hostKey?: string }
    online: boolean
  },
  context: {
    banner: ReactNode
    page: SettingsRootPage | null
    setPage: (page: SettingsRootPage | null) => void
  }
): SettingsFeature {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const sharingOffered = useMobileTeamSharingOffered(
    settings.routeBot.hostKey ? pairedHostIdOfBotsKey(settings.routeBot.hostKey) : undefined
  )
  const from = settings.routeBot.bot.sharedFrom
  if (!from) {
    return { rows: [], page: null }
  }
  const who = from.sharedBy ?? t('bots.share.review.someone', 'Someone')
  const by = sharingOffered
    ? t('bots.share.original.copiedFrom', 'Copied from {{who}}', { who })
    : t('bots.share.original.sharedBy', 'Shared by {{who}}', { who })
  const sharedAt = new Date(from.sharedAt)
  const date = Number.isNaN(sharedAt.getTime())
    ? null
    : new Intl.DateTimeFormat(intlLocale, { month: 'short', day: 'numeric' }).format(sharedAt)
  return {
    rows: [
      {
        key: 'shared-from',
        group: 'identity',
        node: (
          <ListRow
            title={t('bots.share.original.viewOriginal', 'View original')}
            subtitle={date ? `${by} · ${date}` : by}
            subtitleLines={1}
            navigates
            onPress={() => context.setPage('original')}
          />
        )
      }
    ],
    page:
      context.page === 'original' ? (
        <OriginalPage
          client={settings.client}
          online={settings.online}
          from={from}
          banner={context.banner}
          onBack={() => context.setPage(null)}
        />
      ) : null
  }
}

type Read =
  | { kind: 'loading' }
  | { kind: 'read'; review: PhoneShareReview }
  | { kind: 'gone' }
  | { kind: 'failed'; error: string }

function OriginalPage(props: {
  client: RpcClient | null
  /** Off, the page waits for the host under the banner and reads once it answers. */
  online: boolean
  from: SharedFrom
  banner: ReactNode
  onBack: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { client, online } = props
  const connected = useContext(BotHostConnectedContext)
  const { shareId, versionId } = props.from
  const [read, setRead] = useState<Read>({ kind: 'loading' })
  const [nav, setNav] = useState<BotShareReviewPage[]>([])
  useEffect(() => {
    if (!client || !connected) {
      return
    }
    let live = true
    setRead((current) => (current.kind === 'read' ? current : { kind: 'loading' }))
    reviewPhoneBotShare(client, shareId, versionId).then(
      (review) => live && setRead(review ? { kind: 'read', review } : { kind: 'gone' }),
      (error: unknown) =>
        live &&
        // Lost the host meanwhile: the banner says so, and the read runs again once it answers.
        !isHostNotConnectedError(error) &&
        setRead({ kind: 'failed', error: botShareErrorMessage(error) })
    )
    return () => {
      live = false
    }
  }, [client, connected, shareId, versionId])
  useBackClaim(() => {
    if (nav.length > 0) {
      setNav((current) => current.slice(0, -1))
    } else {
      props.onBack()
    }
    return true
  })
  const review = read.kind === 'read' ? read.review : null
  const spots = useMemo(() => (review ? reviewFlagSpots(review, t) : []), [review, t])
  const back = { label: t('bots.lookAround.back', 'Back to Settings'), onPress: props.onBack }
  // Each list or part slides in over the one it opened from.
  const levelNode = (): ReactNode => {
    if (!review) {
      return (
        <>
          <SheetHeader title={t('bots.share.receive.sharedBot', 'Shared bot')} onBack={back} />
          {props.banner}
          {!online ? null : read.kind === 'loading' ? (
            <WaitSpinner color={colors.textMuted} style={styles.loading} />
          ) : (
            <SettingsNote>
              {read.kind === 'failed'
                ? read.error
                : t('bots.share.original.originalGone', 'No longer available')}
            </SettingsNote>
          )}
        </>
      )
    }
    const ctx = {
      review,
      spots,
      open: (page: BotShareReviewPage) => setNav((current) => [...current, page]),
      consent: null
    }
    const page = nav.at(-1)
    if (page) {
      return (
        <>
          <SheetHeader
            title={botShareReviewPageTitle(page, t)}
            subtitle={page.kind === 'part' ? page.detail : undefined}
            onBack={{
              label: nav.length > 1 ? botShareReviewPageTitle(nav.at(-2)!, t) : review.bot.name,
              onPress: () => setNav((current) => current.slice(0, -1))
            }}
          />
          <MobileBotShareReviewPage page={page} ctx={ctx} />
        </>
      )
    }
    return (
      <>
        <SheetHeader title={t('bots.share.receive.sharedBot', 'Shared bot')} onBack={back} />
        {props.banner}
        <MobileBotShareReviewOverview ctx={ctx} choosing={null} />
      </>
    )
  }
  return (
    <PushLevels
      level={nav.length > 0 ? nav.map((entry) => entry.kind).join('/') : 'original'}
      depth={nav.length}
    >
      {levelNode()}
    </PushLevels>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  loading: { paddingVertical: spacing.xl, alignItems: 'center' }
}))
