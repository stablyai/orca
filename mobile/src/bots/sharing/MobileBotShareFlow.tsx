// Share bot as a page of the bot's Settings: the bot as the link shows it, then either its contents and
// Publish link, or its live link and what Update link would send. The desktop's BotShareFlow.
import { useMemo, useState, type ReactNode } from 'react'
import { CloudOff, Link2, ShieldAlert } from 'lucide-react-native'
import { BOT_SHARE_ERRORS } from '../../../../src/shared/bots/bot-share-errors'
import { botShareFlagSpot } from '../../../../src/shared/bots/bot-share-flag-spots'
import { ListRow as OldListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useBottomDrawerModalHostBackClaim } from '../../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Icon } from '../../ui/icon'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'
import { BOT_HERO_FACE, BOT_INLINE_FACE } from '../MobileBotAvatar'
import { MobileBotShareHero } from './MobileBotShareHero'
import { MobileBotTextButton } from '../MobileBotTextButton'
import { MobileShareLinkCopyButton } from './MobileShareLinkCopyButton'
import {
  botShareDate,
  botShareErrorMessage,
  botShareFlagLabel,
  botShareUrlText
} from './bot-share-copy'
import {
  botShareErrorCode,
  publishPhoneBotShare,
  type PhoneShareCandidate
} from './bot-share-operations'
import { useHostOrcaSignIn } from './use-host-orca-sign-in'
import { usePhoneBotShareCandidate } from './use-phone-bot-share-candidate'
import type { PhoneShareLinkState } from './use-phone-bot-share-link'
import { ShareFoot, ShareOverview, type Phase } from './MobileBotShareOverview'
import { SharePartFiles } from './MobileBotShareFiles'
import { ShareListPage } from './MobileBotShareParts'
import {
  shareFlagPage,
  shareListTitle,
  type ShareContext,
  type SharePage
} from './mobile-share-pages'
import { PushLevels } from '../../components/bottom-drawer/BottomDrawer'

export type ShareFlowProps = {
  client: RpcClient | null
  bot: { id: string; name: string }
  avatar: MobileBotAvatarSource
  linkState: PhoneShareLinkState
  sharingOffered?: boolean
  hostName: string
  online: boolean
  banner: ReactNode
  showToast: (message: string, durationMs?: number) => void
  onBack: { label: string; onPress: () => void }
}

export function MobileBotShareFlow(props: ShareFlowProps) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const colors = useUiColors()
  const { client, bot, linkState } = props
  const { read, setLink, reread } = linkState
  const link = read.kind === 'read' ? read.link : null
  const state = usePhoneBotShareCandidate(
    client,
    bot.id,
    read.kind === 'read' ? (link ? 'last' : 'defaults') : 'local'
  )
  const { candidate } = state
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [error, setError] = useState<{ message: string; moved: boolean } | null>(null)
  const [nav, setNav] = useState<SharePage[]>([])
  const clipboard = useClipboardWriter()
  const signIn = useHostOrcaSignIn(client, reread)
  const popPage = nav.length > 0 ? () => setNav((current) => current.slice(0, -1)) : null
  useBottomDrawerModalHostBackClaim(popPage)
  useBackClaim(
    popPage
      ? () => {
          popPage()
          return true
        }
      : null
  )

  const spots = useMemo(
    () => (candidate ? candidate.flags.map((flag) => botShareFlagSpot(flag, candidate)) : []),
    [candidate]
  )
  const secret = spots.find((spot) => spot.flag.kind === 'secret') ?? null
  const open = (page: SharePage) => setNav((current) => [...current, page])
  const upToDate =
    link && candidate && state.committed && link.digest !== null
      ? candidate.botDigest === link.digest && state.note.trim() === (candidate.bot.setupNote ?? '')
      : null

  const copy = async (url: string) => {
    try {
      await clipboard.writeText(url)
      props.showToast(t('bots.share.linkCopied', 'Link copied'))
    } catch {
      props.showToast(t('bots.share.copyFailed', 'Couldn’t copy the link'))
    }
  }

  const publish = async (retried = false, shown: PhoneShareCandidate | null = candidate) => {
    if (!shown || !client) {
      return
    }
    setPhase({ kind: 'busy' })
    setError(null)
    let published: Awaited<ReturnType<typeof publishPhoneBotShare>>
    try {
      published = await publishPhoneBotShare(client, {
        botId: bot.id,
        candidateId: shown.candidateId,
        setupNote: state.note,
        ...(link ? { link: { shareId: link.shareId, expectedVersionId: link.versionId } } : {})
      })
    } catch (cause) {
      const code = botShareErrorCode(cause)
      // An expired preview, or a package made meanwhile: build again from the same picks, once.
      if (
        !retried &&
        (code === BOT_SHARE_ERRORS.expired || code === BOT_SHARE_ERRORS.prepareAgain)
      ) {
        const rebuilt = await state.select({}, { setupNote: shown.bot.setupNote ?? '' })
        if (rebuilt) {
          if (rebuilt.botDigest !== shown.botDigest) {
            setPhase({ kind: 'idle' })
            setError({
              message: t(
                'bots.share.previewChanged',
                'The preview changed. Review it before publishing.'
              ),
              moved: false
            })
            return
          }
          return publish(true, rebuilt)
        }
      }
      if (code === BOT_SHARE_ERRORS.signIn || code === BOT_SHARE_ERRORS.reconnect) {
        setPhase({ kind: 'idle' })
        reread()
        return
      }
      const moved = code === BOT_SHARE_ERRORS.moved
      setPhase({ kind: 'idle' })
      setError({
        message: moved
          ? t('bots.share.movedHere', 'This link was updated somewhere else.')
          : botShareErrorMessage(cause),
        moved
      })
      return
    }
    const first = !link
    setLink({
      shareId: published.share.id,
      url: published.share.url,
      versionId: published.share.pinnedVersionId,
      updatedAt: new Date().toISOString(),
      digest: published.version.packageDigest
    })
    setNav([])
    // The first link goes on the clipboard: sending it is the only thing left to do.
    if (first) {
      await copy(published.share.url)
    }
    setPhase({ kind: 'done', updated: !first })
  }

  const ctx: ShareContext | null = candidate
    ? {
        client,
        botId: bot.id,
        candidate,
        selection: state.selection,
        select: (change) => void state.select(change),
        spots,
        open,
        note: state.note,
        setNote: state.setNote
      }
    : null

  const page = nav.at(-1)
  const pageTitle = (entry: SharePage) =>
    entry.kind === 'part' ? entry.title : shareListTitle(entry.list, t)
  // Each list or part slides in over the one it opened from.
  const levelNode = (): ReactNode => {
    if (page && ctx) {
      const backLabel =
        nav.length > 1
          ? pageTitle(nav.at(-2)!)
          : props.sharingOffered
            ? t('bots.share.shareCopy', 'Send a copy…')
            : t('bots.share.shareBot', 'Share bot…')
      return (
        <>
          <SheetHeader
            title={pageTitle(page)}
            subtitle={
              page.kind === 'part'
                ? page.detail
                : page.list === 'memory'
                  ? t('bots.share.countOf', '{{picked}} of {{all}}', {
                      picked: ctx.selection.memory?.length ?? 0,
                      all: ctx.candidate.available.memory.length
                    })
                  : undefined
            }
            onBack={{ label: backLabel, onPress: () => setNav((current) => current.slice(0, -1)) }}
          />
          {page.kind === 'part' ? (
            <SharePartFiles
              client={client}
              botId={bot.id}
              candidateId={ctx.candidate.candidateId}
              part={page.part}
              showNames={page.showNames === true}
            />
          ) : (
            <ShareListPage list={page.list} ctx={ctx} />
          )}
        </>
      )
    }

    const done = phase.kind === 'done'
    // Over what Update link would send, once a link is out.
    const nextUpdate = link ? t('bots.share.nextUpdate', 'Next update') : undefined
    return (
      <>
        <SheetHeader title={t('bots.share.title', 'Share bot')} onBack={props.onBack} />
        {props.banner}
        <MobileBotShareHero
          avatar={props.avatar}
          faceSize={link && !done ? BOT_INLINE_FACE : BOT_HERO_FACE}
          name={bot.name}
          purpose={
            candidate ? candidate.bot.purpose || t('bots.share.noPurpose', 'No purpose yet') : null
          }
          purposeLines={2}
        />
        {read.kind === 'offline' ? (
          <SettingsSection>
            <OldListRow
              leading={<Icon icon={CloudOff} size={20} color={colors.mutedForeground} />}
              title={
                read.error ?? t('bots.share.linkStatusUnavailable', 'Couldn’t check the share link')
              }
              wrapTitle
              accessory={
                <MobileBotTextButton
                  label={t('settings.bots.retry', 'Retry')}
                  onPress={() => reread()}
                />
              }
            />
          </SettingsSection>
        ) : link ? (
          <ListSection className="-mx-4">
            <ListRow
              leading={{ kind: 'icon', icon: Link2 }}
              title={botShareUrlText(link.url)}
              subtitle={
                done
                  ? phase.updated
                    ? t('bots.share.updatedJustNow', 'Updated just now')
                    : `${t('bots.share.publishedJustNow', 'Published just now')} · ${t(
                        'bots.share.description',
                        'Anyone with the link can make a copy.'
                      )}`
                  : [
                      t('bots.share.updatedAt', 'Updated {{date}}', {
                        date: botShareDate(link.updatedAt, intlLocale, true)
                      }),
                      upToDate === null
                        ? null
                        : upToDate
                          ? t('bots.share.upToDate', 'Up to date')
                          : t('bots.share.changedSince', 'Bot changed since')
                    ]
                      .filter(Boolean)
                      .join(' · ')
              }
              subtitleLines={2}
              trailing={<MobileShareLinkCopyButton onPress={() => void copy(link.url)} />}
            />
          </ListSection>
        ) : null}
        {done ? null : (
          <>
            {secret ? (
              <ListSection className="-mx-4">
                <ListRow
                  leading={{
                    kind: 'custom',
                    node: <Icon icon={ShieldAlert} size={20} color={colors.dangerText} />,
                    width: 24
                  }}
                  title={t('bots.share.secretFoundTitle', 'Secret found')}
                  subtitle={t('bots.share.secretWhere', '{{flag}} in {{where}}, line {{line}}', {
                    flag: botShareFlagLabel(secret.flag.kind, t),
                    where: secret.where,
                    line: secret.flag.line ?? 1
                  })}
                  subtitleLines={2}
                  trailing={
                    shareFlagPage(secret, t) ? (
                      <MobileBotTextButton
                        label={t('bots.share.view', 'View')}
                        onPress={() => {
                          const target = shareFlagPage(secret, t)
                          if (target) {
                            open(target)
                          }
                        }}
                      />
                    ) : undefined
                  }
                />
              </ListSection>
            ) : null}
            {state.error ? (
              <SettingsSection title={nextUpdate}>
                <OldListRow
                  title={state.error}
                  wrapTitle
                  accessory={
                    <MobileBotTextButton
                      label={t('settings.bots.retry', 'Retry')}
                      onPress={() => state.rebuild()}
                    />
                  }
                />
              </SettingsSection>
            ) : null}
            <ShareOverview
              ctx={ctx}
              online={props.online}
              header={state.error ? undefined : nextUpdate}
            />
            {link ? (
              <SettingsNote>
                {t(
                  'bots.share.sameLink',
                  'Goes to the same link. Copies already made stay as they are.'
                )}
              </SettingsNote>
            ) : null}
          </>
        )}
        <ShareFoot
          read={read}
          link={link}
          phase={phase}
          error={error}
          secret={secret !== null}
          upToDate={upToDate}
          ready={
            candidate !== null &&
            !candidate.blocked &&
            state.committed &&
            props.online &&
            read.kind === 'read'
          }
          building={state.building}
          signIn={signIn}
          hostName={props.hostName}
          onPublish={() => void publish()}
          onReload={() => {
            setError(null)
            reread()
          }}
          onDone={props.onBack.onPress}
        />
      </>
    )
  }
  return (
    <PushLevels
      level={page && ctx ? nav.map((entry) => entry.kind).join('/') : 'share'}
      depth={page && ctx ? nav.length : 0}
    >
      {levelNode()}
    </PushLevels>
  )
}
