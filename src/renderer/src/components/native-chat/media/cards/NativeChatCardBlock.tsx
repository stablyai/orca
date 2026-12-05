// A ```orca-ui block (or a ::orca-ui card file) drawn as native cards in place of its JSON. Each
// surface it touches shows the chat's latest state for it; problems show as a compact error card.

import { useContext, useMemo } from 'react'
import { toast } from 'sonner'
import { TriangleAlert } from 'lucide-react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { useTranslate } from '@/i18n/use-translate'
import {
  ORCA_UI_FILE_MAX_LENGTH,
  orcaUiIssue,
  type OrcaUiIssue
} from '../../../../../../shared/native-chat/cards/orca-ui-block'
import { orcaUiBlockView } from '../../../../../../shared/native-chat/cards/orca-ui-chat-surfaces'
import type { OrcaUiSurface } from '../../../../../../shared/native-chat/cards/orca-ui-surface'
import { orcaUiRootScope } from '../../../../../../shared/native-chat/cards/orca-ui-resolve'
import { NativeChatFollowUpSendContext } from '../../messages/follow-up/native-chat-follow-up-send'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import {
  NativeChatCardRenderContext,
  useNativeChatCardHost,
  useNativeChatCards,
  useOrcaUiCardFile,
  useOrcaUiSurfaceRender
} from './native-chat-cards-context'
import { NativeChatCardNode } from './NativeChatCardNode'

const MAX_LISTED_ISSUES = 4

function NativeChatCardIssues({
  issues,
  partial
}: {
  issues: readonly OrcaUiIssue[]
  partial: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="my-2 flex min-w-0 gap-2 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">
      <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-chat-warning" />
      <div className="min-w-0">
        <div className="font-medium text-foreground">
          {partial
            ? t('components.native-chat.cards.partlyShown', 'Part of this card could not be shown')
            : t('components.native-chat.cards.notShown', 'This card could not be shown')}
        </div>
        <ul className="mt-0.5 font-mono text-chat-code [overflow-wrap:anywhere]">
          {issues.slice(0, MAX_LISTED_ISSUES).map((issue) => (
            <li key={`${issue.surfaceId}:${issue.messageIndex}:${issue.path}:${issue.message}`}>
              {issue.path} {issue.message}
            </li>
          ))}
          {issues.length > MAX_LISTED_ISSUES ? (
            <li>
              {t('components.native-chat.cards.moreIssues', '+{{count}} more', {
                count: issues.length - MAX_LISTED_ISSUES
              })}
            </li>
          ) : null}
        </ul>
      </div>
    </div>
  )
}

function Loading(): React.JSX.Element {
  return (
    <div
      aria-hidden
      className="my-3 h-16 animate-pulse rounded-xl border border-border bg-muted/40"
    />
  )
}

function NativeChatCardSurfaceView({
  surface,
  streaming
}: {
  surface: OrcaUiSurface
  streaming: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const followUp = useContext(NativeChatFollowUpSendContext)
  const onLinkClick = useNativeChatLinkClick()
  const send = followUp
    ? (text: string) =>
        followUp.send(text).then((sent) => {
          if (!sent) {
            toast.error(
              t('components.native-chat.cards.sendFailed', "Couldn't send that to the agent")
            )
          }
          return sent
        })
    : null
  const render = useOrcaUiSurfaceRender(
    surface,
    streaming,
    useNativeChatCards(),
    send,
    (url, event: React.MouseEvent<HTMLElement>) => onLinkClick?.(event, url)
  )
  return (
    <NativeChatCardRenderContext value={render}>
      <div data-native-chat-card={surface.surfaceId} className="my-3 min-w-0 text-sm">
        <NativeChatCardNode id="root" scope={orcaUiRootScope(render.data)} />
        {render.unsaved ? (
          <div role="status" className="mt-2 text-xs text-muted-foreground">
            {t(
              'components.native-chat.cards.unsaved',
              "This card's changes are too large to save, so they stay on this screen only"
            )}
          </div>
        ) : null}
      </div>
    </NativeChatCardRenderContext>
  )
}

function NativeChatCardMessages({
  source,
  final,
  maxLength
}: {
  source: string
  final: boolean
  maxLength?: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const chat = useNativeChatCards()?.surfaces ?? null
  const view = useMemo(
    () => orcaUiBlockView(source, final, maxLength, chat),
    [chat, final, maxLength, source]
  )
  if (!final && view.drawn.length === 0) {
    return <Loading />
  }
  const note = (text: string): React.JSX.Element => (
    <div className="my-2 text-xs text-muted-foreground">{text}</div>
  )
  return (
    <>
      {view.drawn.map((surface) => (
        <NativeChatCardSurfaceView key={surface.surfaceId} surface={surface} streaming={!final} />
      ))}
      {view.removed ? note(t('components.native-chat.cards.removed', 'Card removed')) : null}
      {view.updatedEarlier
        ? note(
            t(
              'components.native-chat.cards.updatedEarlier',
              'Updated a card from earlier in this chat'
            )
          )
        : null}
      {view.issues.length > 0 ? (
        <NativeChatCardIssues issues={view.issues} partial={view.drawn.length > 0} />
      ) : null}
    </>
  )
}

/** The ```orca-ui fence's code; `final` once the fence closed or the reply ended. */
export function NativeChatCardBlock({
  source,
  final,
  maxLength
}: {
  source: string
  final: boolean
  maxLength?: number
}): React.JSX.Element {
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="native-chat-card"
      surface="page"
      reportAsCrash={false}
      resetKey={source}
      fallback={({ error }) => (
        <NativeChatCardIssues
          partial={false}
          issues={[orcaUiIssue(error?.message ?? 'Render error')]}
        />
      )}
    >
      <NativeChatCardMessages source={source} final={final} maxLength={maxLength} />
    </RecoverableRenderErrorBoundary>
  )
}

/** A `::orca-ui{file="…"}` card, read from the chat's scratch folder on its host. */
export function NativeChatCardFileBlock({ file }: { file: string }): React.JSX.Element {
  const t = useTranslate()
  const contents = useOrcaUiCardFile(
    file,
    useNativeChatCardHost(),
    useNativeChatCards()?.fileArrived
  )
  if (contents === undefined) {
    return <Loading />
  }
  if (!contents) {
    const message = t(
      'components.native-chat.cards.fileUnavailable',
      '{{file}} could not be read from the chat folder',
      { file }
    )
    return <NativeChatCardIssues partial={false} issues={[orcaUiIssue(message)]} />
  }
  return <NativeChatCardBlock source={contents} final maxLength={ORCA_UI_FILE_MAX_LENGTH} />
}
