import { useContext, useEffect, useMemo, useState } from 'react'
import { Pressable, Text, View, type TextStyle } from 'react-native'
import { truncateToolDetail } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-summary'
import {
  isNativeChatToolOutputClipped,
  nativeChatToolFullPayload,
  nativeChatToolOutputText,
  nativeChatToolOutputPartialSizes
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-output'
import type {
  NativeChatMessage,
  NativeChatToolResultBlock
} from '../../../../../../src/shared/native-chat/native-chat-types'
import type { AgentJournalBoundedPayload } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { chatMetaType, stylesSheet } from '../messages/mobile-native-chat-message-styles'
import { toolStylesSheet } from '../tool-results/mobile-native-chat-tool-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import {
  MobileNativeChatItemSourceContext,
  readMobileNativeChatItem
} from '../projection/mobile-native-chat-item-read'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import type { MobileNativeChatFullToolOutput } from '../tool-results/use-mobile-native-chat-full-tool-output'

// Keep full-content state per row so live transcript revisions cannot overwrite the reader’s requested expansion.

type Load = 'idle' | 'loading' | 'failed'

function ShowFull({
  label,
  failedLabel,
  load,
  type,
  onPress
}: {
  label: string
  failedLabel: string
  load: Load
  type: TextStyle
  onPress: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      style={({ pressed }) => [styles.showFull, pressed && pressedStyle]}
      onPress={onPress}
      disabled={load === 'loading'}
      hitSlop={8}
      accessibilityRole="button"
    >
      <Text style={[styles.showFullText, type]}>{load === 'failed' ? failedLabel : label}</Text>
    </Pressable>
  )
}

export function MobileNativeChatToolOutput({
  body,
  type,
  rootIdentity,
  positionKey,
  fullOutput
}: {
  body: NativeChatToolResultBlock
  type: TextStyle
  rootIdentity: string
  positionKey: string
  fullOutput?: MobileNativeChatFullToolOutput
}): React.JSX.Element {
  const toolStyles = useThemedStyles(toolStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const source = useContext(MobileNativeChatItemSourceContext)
  const { output, isError, fullOutputItemId } = body
  const client = source?.client,
    sessionId = source?.sessionId
  const [expanded, setExpanded] = useState(false)
  const [detail, setDetail] = useState<{
    body: typeof body
    client: typeof client
    sessionId: typeof sessionId
    full?: AgentJournalBoundedPayload
    load: Load
  } | null>(null)
  useEffect(
    () => () =>
      setDetail((held) =>
        held?.body === body && held.client === client && held.sessionId === sessionId ? null : held
      ),
    [body, client, sessionId]
  )
  const controlled = fullOutput !== undefined && fullOutputItemId !== undefined
  const controlledText = controlled && fullOutput.whole ? fullOutput.text : null
  const current =
    detail?.body === body && detail.client === client && detail.sessionId === sessionId
      ? detail
      : null
  const full = controlled ? undefined : current?.full
  const displayOutput = controlledText ?? output
  const shownSource = full?.head ?? displayOutput
  const shownOutput = useMemo(() => nativeChatToolOutputText(shownSource), [shownSource])
  // Keep the 4,000-char display cap after automatic full-output reads so opening a sheet never
  // lays out multi-megabyte output unasked; Copy output already holds fullOutput.text.
  const clipped =
    controlledText !== null
      ? isNativeChatToolOutputClipped(
          { ...body, output: shownOutput, fullOutputItemId: undefined },
          { expanded, fullLoaded: false }
        )
      : isNativeChatToolOutputClipped(
          { ...body, output: shownOutput },
          { expanded, fullLoaded: Boolean(full) }
        )
  const partial = useMemo(() => (full ? nativeChatToolOutputPartialSizes(full) : null), [full])
  const load: Load =
    controlled && controlledText === null
      ? fullOutput.loading
        ? 'loading'
        : fullOutput.headOnly
          ? 'failed'
          : 'idle'
      : (current?.load ?? 'idle')
  const showFull = (): void => {
    if (controlledText !== null || fullOutputItemId === undefined || source === null) {
      setExpanded(true)
      return
    }
    if (controlled) {
      fullOutput.retry()
      return
    }
    setDetail({ body, client, sessionId, load: 'loading' })
    const finish = (full?: AgentJournalBoundedPayload): void => {
      setDetail((held) =>
        held?.body === body && held.client === client && held.sessionId === sessionId
          ? { body, client, sessionId, full, load: full ? 'idle' : 'failed' }
          : held
      )
    }
    readMobileNativeChatItem(source, fullOutputItemId)
      .then((item) =>
        finish(
          item?.itemId === fullOutputItemId
            ? (nativeChatToolFullPayload(item.body) ?? undefined)
            : undefined
        )
      )
      .catch(() => finish())
  }
  return (
    <View>
      <MobileNativeChatOwnedScrollView
        rootIdentity={rootIdentity}
        positionKey={positionKey}
        style={[toolStyles.codeBox, toolStyles.codeScroll]}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
      >
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[toolStyles.codeText, type, isError && toolStyles.errorText]}
        >
          {full || expanded ? shownOutput : truncateToolDetail(shownOutput)}
        </Text>
      </MobileNativeChatOwnedScrollView>
      {partial ? (
        <Text style={[styles.showFullText, type]}>
          {t('session.nativeChatFullContent.partialOutput', 'Showing {{shown}} of {{total}}.', {
            shown: partial.shown,
            total: partial.total
          })}
        </Text>
      ) : null}
      {clipped ? (
        <ShowFull
          label={t('session.nativeChatFullContent.showFullOutput', 'Show full output')}
          failedLabel={t('session.nativeChatFullContent.loadOutputFailed', 'Retry full output')}
          load={load}
          type={type}
          onPress={showFull}
        />
      ) : null}
    </View>
  )
}

export function useMobileNativeChatFullMessage(
  message: NativeChatMessage,
  fontScale: number
): {
  shown: NativeChatMessage
  showFull: React.JSX.Element | null
  recovery: { load: Load; onPress: () => void } | null
} {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const source = useContext(MobileNativeChatItemSourceContext)
  const detail = source?.messageDetail
  const client = source?.client,
    sessionId = source?.sessionId
  const raw = detail?.raw(message.id)
  const type = chatMetaType(fontScale)
  const [request, setRequest] = useState<{
    raw: typeof raw
    client: typeof client
    sessionId: typeof sessionId
    load: Load
  } | null>(null)
  const load =
    request?.raw === raw && request?.client === client && request?.sessionId === sessionId
      ? (request?.load ?? 'idle')
      : 'idle'
  const state = detail?.state(message.id)
  const showFull = (): void => {
    setRequest({ raw, client, sessionId, load: 'loading' })
    const finish = (load: Load): void =>
      setRequest((held) =>
        held?.raw === raw && held?.client === client && held?.sessionId === sessionId
          ? { raw, client, sessionId, load }
          : held
      )
    void detail
      ?.load(message.id)
      .then(() => finish('idle'))
      .catch(() => finish('failed'))
  }
  return {
    shown: message,
    recovery: state === 'available' ? { load, onPress: showFull } : null,
    showFull:
      state === 'partial' ? (
        <Text style={[styles.showFullText, type]}>
          {t('session.nativeChatFullContent.partialMessage', 'Showing part of this message.')}
        </Text>
      ) : state === 'available' ? (
        <ShowFull
          label={t('session.nativeChatFullContent.showFullMessage', 'Show full message')}
          failedLabel={t('session.nativeChatFullContent.loadMessageFailed', 'Retry full message')}
          load={load}
          type={type}
          onPress={showFull}
        />
      ) : null
  }
}
