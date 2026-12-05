// A ```orca-ui block (or a card file) drawn as native React Native cards in the phone chat. Each
// surface it touches shows the chat's latest state for it; problems show as a compact error card.

import { Component, useContext, useMemo, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { TriangleAlert } from 'lucide-react-native'
import {
  ORCA_UI_FILE_MAX_LENGTH,
  orcaUiIssue,
  type OrcaUiIssue
} from '../../../../../src/shared/native-chat/cards/orca-ui-block'
import { orcaUiBlockView } from '../../../../../src/shared/native-chat/cards/orca-ui-chat-surfaces'
import type { OrcaUiSurface } from '../../../../../src/shared/native-chat/cards/orca-ui-surface'
import { orcaUiRootScope } from '../../../../../src/shared/native-chat/cards/orca-ui-resolve'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { triggerSelection } from '../../../platform/haptics/haptics'
import { MobileNativeChatFollowUpSendContext } from '../transcript/follow-up/mobile-native-chat-follow-up-send'
import {
  MobileNativeChatCardRenderContext,
  useMobileNativeChatCards,
  useOrcaUiCardFile,
  useOrcaUiSurfaceRender
} from './mobile-native-chat-card-state'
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
        {issues.slice(0, MAX_LISTED_ISSUES).map((issue) => (
          <Text
            key={`${issue.surfaceId}:${issue.messageIndex}:${issue.path}:${issue.message}`}
            style={styles.issueLine}
          >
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
  state: { error: Error | null; resetKey: string } = { error: null, resetKey: this.props.resetKey }
  static getDerivedStateFromProps(props: { resetKey: string }, state: { resetKey: string }) {
    return props.resetKey === state.resetKey ? null : { error: null, resetKey: props.resetKey }
  }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render(): ReactNode {
    return this.state.error ? (
      <Issues partial={false} issues={[orcaUiIssue(this.state.error.message)]} />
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
  const followUp = useContext(MobileNativeChatFollowUpSendContext)
  const send = followUp
    ? (text: string) => {
        triggerSelection()
        return followUp.send(text)
      }
    : null
  const render = useOrcaUiSurfaceRender(
    surface,
    streaming,
    useMobileNativeChatCards(),
    send,
    openExternalLink
  )
  return (
    <MobileNativeChatCardRenderContext value={render}>
      <View style={styles.surface}>
        <MobileNativeChatCardNode id="root" scope={orcaUiRootScope(render.data)} />
        {render.failed ? (
          <Text style={styles.sendFailed} accessibilityLiveRegion="polite">
            {t('nativeChat.cards.sendFailed', "Couldn't send that to the agent")}
          </Text>
        ) : null}
        {render.unsaved ? (
          <Text style={styles.removed} accessibilityLiveRegion="polite">
            {t(
              'nativeChat.cards.unsaved',
              "This card's changes are too large to save, so they stay on this screen only"
            )}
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
  const chat = useMobileNativeChatCards()?.surfaces ?? null
  const view = useMemo(
    () => orcaUiBlockView(source, final, maxLength, chat),
    [chat, final, maxLength, source]
  )
  if (!final && view.drawn.length === 0) {
    return <Loading />
  }
  return (
    <>
      {view.drawn.map((surface) => (
        <SurfaceView key={surface.surfaceId} surface={surface} streaming={!final} />
      ))}
      {view.removed ? (
        <Text style={styles.removed}>{t('nativeChat.cards.removed', 'Card removed')}</Text>
      ) : null}
      {view.updatedEarlier ? (
        <Text style={styles.removed}>
          {t('nativeChat.cards.updatedEarlier', 'Updated a card from earlier in this chat')}
        </Text>
      ) : null}
      {view.issues.length > 0 ? (
        <Issues issues={view.issues} partial={view.drawn.length > 0} />
      ) : null}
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
  const contents = useOrcaUiCardFile(file, cards?.host ?? null, cards?.fileArrived)
  if (contents === undefined) {
    return <Loading />
  }
  if (!contents) {
    const message = t(
      'nativeChat.cards.fileUnavailable',
      '{{file}} could not be read from the chat folder',
      { file }
    )
    return <Issues partial={false} issues={[orcaUiIssue(message)]} />
  }
  return <MobileNativeChatCardBlock source={contents} final maxLength={ORCA_UI_FILE_MAX_LENGTH} />
}
