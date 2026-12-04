// A ```orca-ui block (or a ::orca-ui card file) drawn as native cards in place of its JSON. Each
// surface it touches shows the chat's latest state for it; problems show as a compact error card.

import { useContext, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { TriangleAlert } from 'lucide-react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { useTranslate } from '@/i18n/use-translate'
import {
  parseOrcaUiBlock,
  type OrcaUiIssue
} from '../../../../../../shared/native-chat/cards/orca-ui-block'
import { orcaUiBlockSurfaceIds } from '../../../../../../shared/native-chat/cards/orca-ui-chat-surfaces'
import {
  applyOrcaUiMessages,
  orcaUiSurfaceIssues,
  type OrcaUiSurface,
  type OrcaUiSurfaces
} from '../../../../../../shared/native-chat/cards/orca-ui-surface'
import {
  isOrcaUiObject,
  orcaUiSetAt,
  type OrcaUiJson,
  type OrcaUiObject
} from '../../../../../../shared/native-chat/cards/orca-ui-data-model'
import {
  orcaUiActionMessage,
  resolveOrcaUiAction
} from '../../../../../../shared/native-chat/cards/orca-ui-action-message'
import {
  orcaUiRootScope,
  type OrcaUiScope
} from '../../../../../../shared/native-chat/cards/orca-ui-resolve'
import type { OrcaUiComponent } from '../../../../../../shared/native-chat/cards/orca-ui-catalog'
import { NativeChatFollowUpSendContext } from '../../messages/follow-up/native-chat-follow-up-send'
import { useNativeChatLinkClick } from '../../links/actions/native-chat-link-click-context'
import { useNativeChatCards } from './native-chat-cards-context'
import {
  NativeChatCardRenderContext,
  type NativeChatCardRender
} from './native-chat-card-render-context'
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
          {issues.slice(0, MAX_LISTED_ISSUES).map((issue, index) => (
            <li key={index}>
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

function NativeChatCardSurfaceView({
  surface,
  streaming
}: {
  surface: OrcaUiSurface
  streaming: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const cards = useNativeChatCards()
  const followUp = useContext(NativeChatFollowUpSendContext)
  const onLinkClick = useNativeChatLinkClick()
  const [sending, setSending] = useState(false)
  // Without a chat to save into (a subagent sheet, a group room), edits live on this copy only.
  const [own, setOwn] = useState<{ revision: number; data: OrcaUiObject } | null>(null)
  const data = !cards && own?.revision === surface.revision ? own.data : surface.dataModel
  const render = useMemo<NativeChatCardRender>(
    () => ({
      surfaceId: surface.surfaceId,
      components: surface.components,
      streaming,
      sending,
      write: (segments, value: OrcaUiJson | undefined) => {
        const written = orcaUiSetAt(data, segments, value)
        const next = isOrcaUiObject(written) ? written : {}
        if (cards) {
          cards.edit(surface.surfaceId, surface.revision, next)
        } else {
          setOwn({ revision: surface.revision, data: next })
        }
      },
      act: followUp
        ? (
            component: OrcaUiComponent,
            scope: OrcaUiScope,
            label: string,
            event: React.MouseEvent<HTMLElement>
          ) => {
            const action = resolveOrcaUiAction(component.action, scope)
            if (action.kind === 'open-url') {
              onLinkClick?.(event, action.url)
              return
            }
            if (action.kind !== 'event') {
              return
            }
            const text = orcaUiActionMessage(
              {
                name: action.name,
                surfaceId: surface.surfaceId,
                sourceComponentId: component.id,
                timestamp: new Date().toISOString(),
                context: action.context,
                ...(action.userMessage ? { userMessage: action.userMessage } : {})
              },
              label
            )
            setSending(true)
            void followUp.send(text).then((sent) => {
              setSending(false)
              if (!sent) {
                toast.error(
                  t('components.native-chat.cards.sendFailed', "Couldn't send that to the agent")
                )
              }
            })
          }
        : null
    }),
    [cards, data, followUp, onLinkClick, sending, streaming, surface, t]
  )
  return (
    <NativeChatCardRenderContext value={render}>
      <div data-native-chat-card={surface.surfaceId} className="my-3 min-w-0 text-sm">
        <NativeChatCardNode id="root" scope={orcaUiRootScope({ dataModel: data })} />
      </div>
    </NativeChatCardRenderContext>
  )
}

function NativeChatCardMessages({
  source,
  final
}: {
  source: string
  final: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const cards = useNativeChatCards()
  const block = useMemo(() => parseOrcaUiBlock(source, final), [source, final])
  // This block on its own: what draws where the chat holds no fold (or doesn't know the block).
  const alone = useMemo(() => {
    const surfaces: OrcaUiSurfaces = new Map()
    const issues = applyOrcaUiMessages(surfaces, block.messages)
    return { surfaces, issues }
  }, [block])
  const ids = orcaUiBlockSurfaceIds(block.messages)
  const shown = ids.map((id) => ({
    id,
    surface: cards?.surfaces.get(id) ?? alone.surfaces.get(id)
  }))
  const issues = final
    ? [
        ...block.issues,
        ...alone.issues.filter((issue) => !cards?.surfaces.has(issue.surfaceId)),
        ...shown.flatMap(({ surface }) => (surface ? orcaUiSurfaceIssues(surface) : []))
      ]
    : []
  const drawn = shown.filter(
    ({ surface }) => surface && !surface.deleted && surface.components.has('root')
  )
  if (!final && drawn.length === 0) {
    return (
      <div
        aria-hidden
        className="my-3 h-16 animate-pulse rounded-xl border border-border bg-muted/40"
      />
    )
  }
  return (
    <>
      {drawn.map(({ id, surface }) => (
        <NativeChatCardSurfaceView key={id} surface={surface!} streaming={!final} />
      ))}
      {shown.some(({ surface }) => surface?.deleted) &&
      drawn.length === 0 &&
      issues.length === 0 ? (
        <div className="my-2 text-xs text-muted-foreground">
          {t('components.native-chat.cards.removed', 'Card removed')}
        </div>
      ) : null}
      {issues.length > 0 ? (
        <NativeChatCardIssues issues={issues} partial={drawn.length > 0} />
      ) : null}
    </>
  )
}

function Contained({
  resetKey,
  children
}: {
  resetKey: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="native-chat-card"
      surface="page"
      reportAsCrash={false}
      resetKey={resetKey}
      fallback={({ error }) => (
        <NativeChatCardIssues
          partial={false}
          issues={[
            {
              code: 'VALIDATION_FAILED',
              surfaceId: '',
              path: '/',
              message: error?.message ?? 'Render error',
              messageIndex: null
            }
          ]}
        />
      )}
    >
      {children}
    </RecoverableRenderErrorBoundary>
  )
}

/** The ```orca-ui fence's code; `final` once the fence closed or the reply ended. */
export function NativeChatCardBlock({
  source,
  final
}: {
  source: string
  final: boolean
}): React.JSX.Element {
  return (
    <Contained resetKey={source}>
      <NativeChatCardMessages source={source} final={final} />
    </Contained>
  )
}

/** A `::orca-ui{file="…"}` card, read from the chat's scratch folder on its host. */
export function NativeChatCardFileBlock({ file }: { file: string }): React.JSX.Element {
  const t = useTranslate()
  const cards = useNativeChatCards()
  const contents = cards?.file(file)
  if (contents === undefined && cards) {
    return (
      <div
        aria-hidden
        className="my-3 h-16 animate-pulse rounded-xl border border-border bg-muted/40"
      />
    )
  }
  if (!contents) {
    return (
      <NativeChatCardIssues
        partial={false}
        issues={[
          {
            code: 'VALIDATION_FAILED',
            surfaceId: '',
            path: '/',
            message: t(
              'components.native-chat.cards.fileUnavailable',
              '{{file}} could not be read from the chat folder',
              { file }
            ),
            messageIndex: null
          }
        ]}
      />
    )
  }
  return <NativeChatCardBlock source={contents} final />
}
