import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import { Pressable, Text, View, type TextInputInstance } from 'react-native'
import { ChevronDown, ChevronUp, X } from 'lucide-react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { MobileSearchField } from '../../../../components/controls/MobileSearchField'
import { NavBarButton } from '../../../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { RouteBackActiveContext, ScreenCoveredContext } from '../../../../navigation/route-shown'
import { useBackClaim } from '../../../../navigation/use-back-claim'
import {
  captureSearchFocus,
  chatComposerField
} from '../../../../platform/keyboard/search-return-focus'
import {
  useDoubleControl,
  useMobileSearchKey
} from '../../../../platform/keyboard/use-mobile-search-key'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { OlderPagePhase } from '../ingestion/use-mobile-older-page-loader'
import type { MobileNativeChatItemJump } from '../viewport/use-mobile-native-chat-item-navigation'
import { ChatFindAction } from './chat-find-action'
import { findChatMessages } from './chat-find'

export function useMobileChatFind(args: {
  scope: string
  rows: readonly NativeChatMessage[]
  keyOf: (row: NativeChatMessage) => string
  beginUserScroll: () => void
  hasMore?: boolean
  olderPages: OlderPagePhase
  loadEarlier: () => void
}) {
  const { scope, rows, keyOf, beginUserScroll, hasMore, olderPages, loadEarlier } = args
  const t = useMobileTranslation()
  const styles = useThemedStyles(sheet)
  const action = useContext(ChatFindAction)
  const top = useContext(RouteBackActiveContext)
  const covered = useContext(ScreenCoveredContext)
  const [opened, setOpened] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [selected, select] = useState<string | null>(null)
  const [landed, setLanded] = useState<string | null>(null)
  const input = useRef<TextInputInstance>(null)
  const active = top && !covered
  const visible = opened === scope
  const needle = visible ? query.trim() : ''
  const matches = useMemo(() => findChatMessages(rows, needle), [rows, needle])
  const at = selected === null ? -1 : matches.findIndex((hit) => hit.row.id === selected)
  const index = at < 0 ? matches.length - 1 : at
  const hit = matches[index]
  const change = (text: string) => {
    setQuery(text)
    select(null)
    setLanded(null)
  }
  const returnFocus = useRef<{
    scope: string
    restore: ReturnType<typeof captureSearchFocus>
  } | null>(null)
  // Back can arrive from the native bridge outside a React input event. Wait for the search
  // field to unmount before moving the caret, and never carry focus across chats.
  useLayoutEffect(() => {
    if (visible) {
      return
    }
    const origin = returnFocus.current
    returnFocus.current = null
    if (active && origin?.scope === scope) {
      origin.restore?.()
    }
  }, [visible, active, scope])
  const close = () => {
    setOpened(null)
    change('')
    return true
  }
  const open = () => {
    if (visible) {
      input.current?.focus()
    } else {
      returnFocus.current = { scope, restore: captureSearchFocus(true) }
      change('')
      setOpened(scope)
    }
  }
  useMobileSearchKey('f', active ? (visible ? close : open) : null)
  useDoubleControl(active ? scope : null, () => {
    const field = chatComposerField()
    if (!field) {
      return
    }
    if (visible) {
      returnFocus.current = null
      close()
    }
    field.focus({ preventScroll: true })
  })
  useBackClaim(visible && active ? close : null)
  if (opened !== null && opened !== scope) {
    close()
  }
  useEffect(() => {
    if (action && active) {
      action.current = open
      return () => {
        action.current = null
      }
    }
  }, [action, active, visible, scope])
  const move = (delta: number) => {
    if (hit) {
      select(matches[(index + delta + matches.length) % matches.length]!.row.id)
      setLanded(null)
    }
  }
  useFindInputKeys(visible && active, input, close, move)

  const jump: MobileNativeChatItemJump | undefined =
    hit && active && landed !== hit.row.id
      ? {
          rowKey: keyOf(hit.row),
          match: hit.match,
          beforeScroll: beginUserScroll,
          complete: () => {
            select(hit.row.id)
            setLanded(hit.row.id)
          }
        }
      : undefined
  const bar = visible ? (
    <View style={styles.bar}>
      <View style={styles.controls}>
        <MobileSearchField
          inputRef={input}
          autoFocus
          value={query}
          onChangeText={change}
          placeholder={t('chat.find.title', 'Find in chat')}
          style={styles.field}
          onSubmitEditing={() => move(1)}
        />
        {needle ? (
          <Text accessibilityLiveRegion="polite" style={styles.count}>
            {index + 1}/{matches.length}
          </Text>
        ) : null}
        <NavBarButton
          icon={ChevronUp}
          disabled={!hit}
          accessibilityLabel={t('chat.find.previous', 'Previous matching message')}
          onPress={() => move(-1)}
        />
        <NavBarButton
          icon={ChevronDown}
          disabled={!hit}
          accessibilityLabel={t('chat.find.next', 'Next matching message')}
          onPress={() => move(1)}
        />
        <NavBarButton
          icon={X}
          accessibilityLabel={t('components.bottomSearchBar.closeSearch', 'Close search')}
          onPress={close}
        />
      </View>
      {needle ? (
        <View style={styles.summary}>
          <Text style={styles.preview} numberOfLines={2}>
            {hit ? (
              <>
                {hit.before}
                <Text style={styles.match}>{hit.match}</Text>
                {hit.after}
              </>
            ) : (
              t('chat.find.none', 'No matching messages')
            )}
          </Text>
          {hasMore && olderPages !== 'unavailable' ? (
            <Pressable
              style={styles.load}
              accessibilityRole="button"
              disabled={olderPages === 'loading'}
              onPress={loadEarlier}
            >
              <Text style={styles.more}>
                {olderPages === 'loading'
                  ? t('chat.listHeader.loadingEarlier', 'Loading earlier messages')
                  : olderPages === 'failed'
                    ? t('chat.listHeader.tryAgain', 'Try Again')
                    : t('chat.find.earlier', 'Search earlier messages')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  ) : null
  return { bar, jump, row: hit?.row }
}

function useFindInputKeys(
  enabled: boolean,
  input: RefObject<TextInputInstance | null>,
  close: () => void,
  move: (delta: number) => void
) {
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (
      (event.key !== 'Enter' && event.key !== 'Escape') ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !input.current?.isFocused()
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      close()
    } else {
      move(event.shiftKey ? -1 : 1)
    }
  })
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') {
      return
    }
    const keyDown = (event: KeyboardEvent) => handle(event)
    document.addEventListener('keydown', keyDown, true)
    return () => document.removeEventListener('keydown', keyDown, true)
  }, [enabled])
}

const sheet = themedStyleSheet((colors) => ({
  bar: {
    backgroundColor: colors.chatCanvas,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs
  },
  controls: { flexDirection: 'row', alignItems: 'center' },
  field: { flex: 1, minWidth: 0 },
  count: { ...type.chatMeta, color: colors.textSecondary, marginLeft: spacing.sm },
  summary: { gap: spacing.xs, padding: spacing.sm },
  preview: { ...type.footnote, color: colors.textSecondary },
  match: { fontWeight: '700', color: colors.textPrimary, textDecorationLine: 'underline' },
  load: { alignSelf: 'flex-start', paddingVertical: spacing.xs },
  more: { ...type.footnote, color: colors.accentBlue }
}))
