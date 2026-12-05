// A ```orca-ui block (or a card file) drawn as native React Native cards in the phone chat. Each
// surface it touches shows the chat's latest state for it; problems show as a compact error card.

import { Component, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { TriangleAlert } from 'lucide-react-native'
import {
  ORCA_UI_FILE_MAX_LENGTH,
  parseOrcaUiBlock,
  type OrcaUiIssue
} from '../../../../../src/shared/native-chat/cards/orca-ui-block'
import { orcaUiBlockSurfaceIds } from '../../../../../src/shared/native-chat/cards/orca-ui-chat-surfaces'
import {
  ORCA_UI_MAX_EXPANDED_COMPONENTS,
  applyOrcaUiMessages,
  orcaUiExpandedSize,
  orcaUiSurfaceIssues,
  type OrcaUiSurface,
  type OrcaUiSurfaces
} from '../../../../../src/shared/native-chat/cards/orca-ui-surface'
import {
  isOrcaUiObject,
  orcaUiGetAt,
  orcaUiPointer,
  orcaUiSetAt,
  type OrcaUiObject
} from '../../../../../src/shared/native-chat/cards/orca-ui-data-model'
import {
  orcaUiActionMessage,
  resolveOrcaUiAction
} from '../../../../../src/shared/native-chat/cards/orca-ui-action-message'
import { orcaUiRootScope } from '../../../../../src/shared/native-chat/cards/orca-ui-resolve'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { triggerSelection } from '../../../platform/haptics/haptics'
import { MobileNativeChatFollowUpSendContext } from '../transcript/follow-up/mobile-native-chat-follow-up-send'
import {
  MobileNativeChatCardFileSourceContext,
  useMobileNativeChatCards
} from './mobile-native-chat-cards-context'
import {
  cachedMobileNativeChatVisual,
  readMobileNativeChatVisual
} from '../visual/mobile-native-chat-visual-read'
import {
  MobileNativeChatCardRenderContext,
  type MobileNativeChatCardRender
} from './mobile-native-chat-card-render'
import { MobileNativeChatCardNode } from './MobileNativeChatCardNode'
import { cardStyles } from './mobile-native-chat-card-styles'
import { openExternalLink } from '../../../platform/external-links/external-link'

const MAX_LISTED_ISSUES = 4

function Issues({
  issues,
  partial
}: {
  issues: readonly OrcaUiIssue[]
  partial: boolean
}): React.JSX.Element {
  const t = useMobileTranslation()
  const styles = useThemedStyles(cardStyles)
  const colors = useMobileColors()
  return (
    <View style={styles.issues} accessibilityRole="alert">
      <TriangleAlert size={14} color={colors.statusAmber} />
      <View style={styles.issuesBody}>
        <Text style={styles.issuesTitle}>
          {partial
            ? t('nativeChat.cards.partlyShown', 'Part of this card could not be shown')
            : t('nativeChat.cards.notShown', 'This card could not be shown')}
        </Text>
        {issues.slice(0, MAX_LISTED_ISSUES).map((issue, index) => (
          <Text key={index} style={styles.issueLine}>
            {issue.path} {issue.message}
          </Text>
        ))}
        {issues.length > MAX_LISTED_ISSUES ? (
          <Text style={styles.issueLine}>
            {t('nativeChat.cards.moreIssues', '+{{count}} more', {
              count: issues.length - MAX_LISTED_ISSUES
            })}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

class Contained extends Component<
  { children: ReactNode; resetKey: string },
  { error: Error | null; resetKey: string }
> {
  state = { error: null as Error | null, resetKey: this.props.resetKey }
  static getDerivedStateFromProps(props: { resetKey: string }, state: { resetKey: string }) {
    return props.resetKey === state.resetKey ? null : { error: null, resetKey: props.resetKey }
  }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render(): ReactNode {
    return this.state.error ? (
      <Issues
        partial={false}
        issues={[
          {
            code: 'VALIDATION_FAILED',
            surfaceId: '',
            path: '/',
            message: this.state.error.message,
            messageIndex: null
          }
        ]}
      />
    ) : (
      this.props.children
    )
  }
}

function SurfaceView({
  surface,
  streaming
}: {
  surface: OrcaUiSurface
  streaming: boolean
}): React.JSX.Element {
  const t = useMobileTranslation()
  const styles = useThemedStyles(cardStyles)
  const cards = useMobileNativeChatCards()
  const followUp = useContext(MobileNativeChatFollowUpSendContext)
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [own, setOwn] = useState<{ revision: number; data: OrcaUiObject } | null>(null)
  const data = !cards && own?.revision === surface.revision ? own.data : surface.dataModel
  const render = useMemo<MobileNativeChatCardRender>(
    () => ({
      components: surface.components,
      streaming,
      sending,
      write: (segments, value) => {
        if (JSON.stringify(orcaUiGetAt(data, segments)) === JSON.stringify(value)) {
          return
        }
        const written = orcaUiSetAt(data, segments, value)
        const next = isOrcaUiObject(written) ? written : {}
        if (cards) {
          cards.edit(surface.surfaceId, surface.revision, {
            [orcaUiPointer(segments)]: value ?? null
          })
        } else {
          setOwn({ revision: surface.revision, data: next })
        }
      },
      act: followUp
        ? (component, scope, label) => {
            const action = resolveOrcaUiAction(component.action, scope)
            if (action.kind === 'open-url') {
              openExternalLink(action.url)
              return
            }
            if (action.kind !== 'event') {
              return
            }
            triggerSelection()
            setSending(true)
            setFailed(false)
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
            void followUp.send(text).then((sent) => {
              setSending(false)
              setFailed(!sent)
            })
          }
        : null
    }),
    [cards, data, followUp, sending, streaming, surface]
  )
  return (
    <MobileNativeChatCardRenderContext value={render}>
      <View style={styles.surface}>
        <MobileNativeChatCardNode id="root" scope={orcaUiRootScope({ dataModel: data })} />
        {failed ? (
          <Text style={styles.sendFailed} accessibilityLiveRegion="polite">
            {t('nativeChat.cards.sendFailed', "Couldn't send that to the agent")}
          </Text>
        ) : null}
      </View>
    </MobileNativeChatCardRenderContext>
  )
}

function Loading(): React.JSX.Element {
  const styles = useThemedStyles(cardStyles)
  return <View style={styles.loading} />
}

function Messages({
  source,
  final,
  maxLength
}: {
  source: string
  final: boolean
  maxLength?: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const styles = useThemedStyles(cardStyles)
  const cards = useMobileNativeChatCards()
  const block = useMemo(
    () => parseOrcaUiBlock(source, final, maxLength),
    [source, final, maxLength]
  )
  const alone = useMemo(() => {
    const surfaces: OrcaUiSurfaces = new Map()
    return { surfaces, issues: applyOrcaUiMessages(surfaces, block.messages) }
  }, [block])
  const shown = orcaUiBlockSurfaceIds(block.messages).map((id) => ({
    id,
    surface: cards?.surfaces.get(id) ?? alone.surfaces.get(id)
  }))
  // In a chat, an update to a card made before the loaded history isn't an error: it's just not here.
  const offPage = cards ? shown.filter(({ surface }) => !surface).map(({ id }) => id) : []
  const issues = final
    ? [
        ...block.issues,
        ...alone.issues.filter(
          (issue) => !cards?.surfaces.has(issue.surfaceId) && !offPage.includes(issue.surfaceId)
        ),
        ...shown.flatMap(({ surface }) => (surface ? orcaUiSurfaceIssues(surface) : []))
      ]
    : []
  const drawn = shown.filter(
    ({ surface }) =>
      surface &&
      !surface.deleted &&
      surface.components.has('root') &&
      orcaUiExpandedSize(surface) <= ORCA_UI_MAX_EXPANDED_COMPONENTS
  )
  if (!final && drawn.length === 0) {
    return <Loading />
  }
  const quiet = drawn.length === 0 && issues.length === 0
  return (
    <>
      {drawn.map(({ id, surface }) => (
        <SurfaceView key={id} surface={surface!} streaming={!final} />
      ))}
      {quiet && shown.some(({ surface }) => surface?.deleted) ? (
        <Text style={styles.removed}>{t('nativeChat.cards.removed', 'Card removed')}</Text>
      ) : null}
      {quiet && offPage.length > 0 ? (
        <Text style={styles.removed}>
          {t('nativeChat.cards.updatedEarlier', 'Updated a card from earlier in this chat')}
        </Text>
      ) : null}
      {issues.length > 0 ? <Issues issues={issues} partial={drawn.length > 0} /> : null}
    </>
  )
}

export function MobileNativeChatCardBlock({
  source,
  final,
  maxLength
}: {
  source: string
  final: boolean
  maxLength?: number
}): React.JSX.Element {
  return (
    <Contained resetKey={source}>
      <Messages source={source} final={final} maxLength={maxLength} />
    </Contained>
  )
}

export function MobileNativeChatCardFileBlock({ file }: { file: string }): React.JSX.Element {
  const t = useMobileTranslation()
  const cards = useMobileNativeChatCards()
  const cardsRef = useRef(cards)
  cardsRef.current = cards
  const visualSource = useContext(MobileNativeChatCardFileSourceContext)
  const cached = visualSource ? cachedMobileNativeChatVisual(visualSource, file)?.html : undefined
  const [read, setRead] = useState<{ file: string; html: string | null } | null>(null)
  // Read once per file while shown; what came back stays with this card after the cache drops it.
  useEffect(() => {
    if (!visualSource || cachedMobileNativeChatVisual(visualSource, file)) {
      return
    }
    let live = true
    void readMobileNativeChatVisual(visualSource, file).then((result) => {
      if (live) {
        setRead({ file, html: result.kind === 'ready' ? result.html : null })
        if (result.kind === 'ready') {
          cardsRef.current?.fileArrived()
        }
      }
    })
    return () => {
      live = false
    }
  }, [file, visualSource])
  const contents =
    (read?.file === file ? read.html : undefined) ?? cached ?? (visualSource ? undefined : null)
  if (contents === undefined) {
    return <Loading />
  }
  if (!contents) {
    return (
      <Issues
        partial={false}
        issues={[
          {
            code: 'VALIDATION_FAILED',
            surfaceId: '',
            path: '/',
            message: t(
              'nativeChat.cards.fileUnavailable',
              '{{file}} could not be read from the chat folder',
              { file }
            ),
            messageIndex: null
          }
        ]}
      />
    )
  }
  return <MobileNativeChatCardBlock source={contents} final maxLength={ORCA_UI_FILE_MAX_LENGTH} />
}
