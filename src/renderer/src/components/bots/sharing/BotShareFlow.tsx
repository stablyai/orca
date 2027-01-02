// The one Share dialog every Share opens: the bot as the link shows it, then by the bot's state either
// its contents and Publish link, or its live link, what Update link would send, and Stop sharing.
import { useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { copyLinkText } from '@/lib/clipboard/copy-link-text'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import type { Bot } from '#shared/bot-types'
import {
  botSharePageTitle,
  botShareFlagPage,
  type BotSharePage
} from '#shared/bots/sharing/bot-share-pages'
import { BOT_SHARE_ERRORS } from '#shared/bots/sharing/bot-share-errors'
import { useOrcaCloudSignedOut } from '../connectors/orca-cloud-signed-out'
import {
  candidateFlagSpots,
  type BotShareFlagSpot
} from '#shared/bots/sharing/bot-share-flag-spots'
import { openBotHomeFileAtLine } from './bot-share-go-to-line'
import type { BotShareContext } from './bot-share-pages'
import { publishBotShare, settleBotShare, stopBotShare, updateBotShare } from './bot-share-rpc'
import {
  BotShareDrillIn,
  BotShareHero,
  BotShareLinkBlock,
  BotShareOfflineRow,
  BotShareSecretNotice,
  BotShareUpdatedLine
} from './BotShareDialog'
import { BODY, Contents, Footer, type Phase } from './BotShareFooter'
import { useBotShareCandidate, type BotShareCandidateState } from './use-bot-share-candidate'
import type { BotShareCandidateSummary } from '#shared/bots/sharing/bot-package'
import { useBotShareLink, type BotShareLink, type BotShareStart } from './use-bot-share-link'

type BotShareFlowProps = {
  bot: Bot
  start?: BotShareStart
  onClose: () => void
  onChanged?: () => void
}

export function BotShareFlow({
  link,
  shareId,
  ...props
}: BotShareFlowProps & { link?: BotShareLink | null; shareId?: string }): React.JSX.Element {
  const signedOut = useOrcaCloudSignedOut(props.bot.hostId)
  const linkState = useBotShareLink(props.bot, link, signedOut, shareId)
  return <BotSharePreview {...props} linkState={linkState} />
}

export function BotSharePreview({
  bot,
  start = 'open',
  linkState,
  onClose,
  onChanged
}: BotShareFlowProps & { linkState: ReturnType<typeof useBotShareLink> }): React.JSX.Element {
  const { read } = linkState
  const link = read.kind === 'read' ? read.link : null
  // A bot with a live link starts from what it was last published with; one without starts from the
  // defaults (memory off), whatever an older link left behind.
  const state = useBotShareCandidate(
    bot,
    read.kind === 'read' ? (link ? 'last' : 'defaults') : 'local'
  )
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="flush"
        showCloseButton={false}
        className="grid max-h-[calc(100vh-3rem)] grid-rows-[minmax(0,1fr)_auto] overflow-hidden sm:max-w-[520px]"
        onInteractOutside={preventOutsideDismissWhenDirty(() => state.hasUnpublishedEdits())}
      >
        <ShareBody
          bot={bot}
          start={start}
          linkState={linkState}
          state={state}
          onClose={onClose}
          onChanged={onChanged}
        />
      </DialogContent>
    </Dialog>
  )
}

/** When a publish just landed; the link's own time arrives on the next read. */
function justNow(): string {
  return new Date().toISOString()
}

/** The note as a link carries it, near enough to compare with the candidate's. */
function noteOf(note: string): string {
  return note.trim()
}

function ShareBody({
  bot,
  start,
  linkState,
  state,
  onClose,
  onChanged
}: {
  bot: Bot
  start: BotShareStart
  linkState: ReturnType<typeof useBotShareLink>
  state: BotShareCandidateState
  onClose: () => void
  onChanged?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { read, setLink, reread } = linkState
  const link = read.kind === 'read' ? read.link : null
  const { candidate } = state
  const [phase, setPhase] = useState<Phase>(
    start === 'stop' ? { kind: 'confirmStop' } : { kind: 'idle' }
  )
  const [error, setError] = useState<{ message: string; moved: boolean } | null>(null)
  const [nav, setNav] = useState<BotSharePage[]>([])

  const spots = useMemo(
    () => (candidate ? candidateFlagSpots(candidate, state.note, t) : []),
    [candidate, state.note, t]
  )
  const secret = spots.find((spot) => spot.flag.kind === 'secret') ?? null
  // The note goes back to the front: editing it can empty the Safety check it was opened from.
  const open = (page: BotSharePage): void =>
    setNav((nav) => (page.kind === 'list' && page.list === 'note' ? [page] : [...nav, page]))
  const goToLine = (spot: BotShareFlagSpot): void => {
    if (spot.homePath && spot.flag.line !== null) {
      if (openBotHomeFileAtLine(bot, spot.homePath, spot.flag.line)) {
        onClose()
      } else {
        toast.error(t('bots.share.openFailed', 'Orca could not open this file.'))
      }
    }
  }
  const upToDate =
    link && candidate && state.committed && link.digest !== null
      ? candidate.botDigest === link.digest &&
        noteOf(state.note) === (candidate.bot.setupNote ?? '')
      : null

  const publish = async (
    retried = false,
    shown: BotShareCandidateSummary | null = candidate
  ): Promise<void> => {
    if (!shown) {
      return
    }
    // At once, so a second click finds the button off.
    flushSync(() => setPhase({ kind: 'busy' }))
    setError(null)
    const result = await settleBotShare(
      link
        ? updateBotShare(bot, shown.candidateId, state.note, {
            shareId: link.shareId,
            expectedVersionId: link.versionId
          })
        : publishBotShare(bot, shown.candidateId, state.note)
    )
    if (!result.ok) {
      // An expired preview, or a package made meanwhile: build again from the same picks, once.
      if (
        !retried &&
        (result.code === BOT_SHARE_ERRORS.expired || result.code === BOT_SHARE_ERRORS.prepareAgain)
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
      setPhase({ kind: 'idle' })
      const moved = result.code === BOT_SHARE_ERRORS.moved
      setError({
        // Reload here does what the shipped line asks (open Share bot again).
        message: moved
          ? t('bots.share.movedHere', 'This link was updated somewhere else.')
          : result.error,
        moved
      })
      return
    }
    const { share, version } = result.value
    const first = !link
    state.markPublished()
    setLink({
      shareId: share.id,
      url: share.url,
      versionId: share.pinnedVersionId,
      updatedAt: justNow(),
      digest: version.packageDigest
    })
    onChanged?.()
    setNav([])
    // The first link goes on the clipboard: sending it is the only thing left to do.
    const copied = first ? await copyLinkText(share.url) : false
    setPhase({ kind: 'done', updated: !first, copied })
  }

  const stop = async (): Promise<void> => {
    if (!link) {
      return
    }
    setPhase({ kind: 'stopping' })
    setError(null)
    const result = await settleBotShare(stopBotShare(link.shareId, bot))
    if (!result.ok) {
      setPhase({ kind: 'confirmStop' })
      setError({ message: result.error, moved: false })
      return
    }
    toast.success(t('bots.share.stopped', 'Stopped sharing {{name}}', { name: bot.name }))
    onChanged?.()
    if (start === 'stop') {
      onClose()
      return
    }
    setLink(null)
    setPhase({ kind: 'idle' })
  }

  const ctx: BotShareContext | null = candidate
    ? {
        bot,
        candidate,
        selection: state.selection,
        select: (change) => void state.select(change),
        spots,
        open,
        goToLine,
        note: state.note,
        setNote: state.setNote
      }
    : null
  const page = nav.at(-1)
  if (page && ctx) {
    return (
      <>
        <div className={BODY} inert={phase.kind === 'busy'}>
          <BotShareDrillIn
            // Each page mounts fresh, so it takes focus as it opens.
            key={`${nav.length} ${botSharePageTitle(page, t)}`}
            page={page}
            ctx={ctx}
            backLabel={nav.length > 1 ? botSharePageTitle(nav.at(-2)!, t) : bot.name}
            onBack={() => setNav((current) => current.slice(0, -1))}
          />
        </div>
        <Footer
          {...{ bot, state, read, link, phase, error, secret, upToDate, start }}
          onPublish={() => void publish()}
          onStop={() => void stop()}
          setPhase={setPhase}
          onReload={() => {
            setError(null)
            reread()
          }}
          onClose={onClose}
        />
      </>
    )
  }

  const done = phase.kind === 'done'
  return (
    <>
      <div className={BODY} inert={phase.kind === 'busy'}>
        <BotShareHero
          bot={bot}
          purpose={candidate ? candidate.bot.purpose : state.error ? null : undefined}
          compact={Boolean(link) && !done}
        />
        {read.kind === 'loading' ? (
          <BotShareLinkBlock url={null} copied={false} meta={null} />
        ) : read.kind === 'offline' ? (
          <BotShareOfflineRow error={read.error} onRetry={reread} />
        ) : link ? (
          <BotShareLinkBlock
            url={link.url}
            copied={done && phase.copied}
            meta={
              done ? (
                phase.updated ? (
                  t('bots.share.updatedJustNow', 'Updated just now')
                ) : (
                  <>
                    {t('bots.share.publishedJustNow', 'Published just now')}
                    <span aria-hidden className="opacity-60">
                      ·
                    </span>
                    {t('bots.share.description', 'Anyone with the link can make a copy.')}
                  </>
                )
              ) : (
                <BotShareUpdatedLine updatedAt={link.updatedAt} upToDate={upToDate} />
              )
            }
          />
        ) : null}
        {done ? null : (
          <>
            {secret ? (
              <BotShareSecretNotice
                spot={secret}
                onView={
                  botShareFlagPage(secret, t)
                    ? () => {
                        const target = botShareFlagPage(secret, t)
                        if (target) {
                          open(target)
                        }
                      }
                    : null
                }
                onGoToLine={
                  secret.homePath && secret.flag.line !== null ? () => goToLine(secret) : null
                }
              />
            ) : null}
            <Contents state={state} ctx={ctx} shared={Boolean(link)} />
          </>
        )}
      </div>
      <Footer
        {...{ bot, state, read, link, phase, error, secret, upToDate, start }}
        onPublish={() => void publish()}
        onStop={() => void stop()}
        setPhase={setPhase}
        onReload={() => {
          setError(null)
          reread()
        }}
        onClose={onClose}
      />
    </>
  )
}
