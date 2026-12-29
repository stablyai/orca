// Inline HTML visuals for Mobile Bot Item descriptions and bot/agent comments: prefers committed
// chat-attachment store files matching `directive.file` via `agentSessionAttachment.readTextChunk`,
// and falls back to `item.chat.id` (`!item.chat.gone`) via `agentSession.readVisual`.

import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Platform, Pressable, StyleSheet, Text, View, type HostInstance } from 'react-native'
import { BarChart3 } from 'lucide-react-native'
import type { NativeChatVisualDirective } from '../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import {
  readNativeChatVisualAttachment,
  resolveNativeChatVisualAttachmentPath,
  type NativeChatVisualAttachmentDocument
} from '../../../../src/shared/native-chat/visuals/native-chat-visual-attachment'
import { botItemCommentFiles } from '../../../../src/shared/bots/items/bot-item-comment-files'
import type { BotItem } from '../../../../src/shared/bots/items/bot-items'
import { createMobileChatAttachmentReader } from '../../files/attachments/mobile-chat-attachment-read'
import {
  MobileNativeChatVisual,
  MobileNativeChatVisualView
} from '../../session/native-chat/visual/MobileNativeChatVisual'
import type { MobileNativeChatVisualState } from '../../session/native-chat/visual/use-mobile-native-chat-visual'
import type { MobileNativeChatVisualRender } from '../../session/native-chat/visual/mobile-native-chat-visual-context'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { pressedStyle, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT } from '../../session/native-chat/visual/mobile-native-chat-visual-host-document'
import { useWebCommentImageGridVisible } from './use-bot-item-comment-images'

export type MobileBotItemVisualSource = {
  client: RpcClient
  /** Fallback chat session id when `!item.chat.gone`, else null. */
  sessionId: string | null
  /** Committed chat-attachment store paths attached to this comment or description. */
  files: readonly string[]
}

const MAX_CACHE_ENTRIES = 16
const MAX_CACHE_CHARS = 4 * 1024 * 1024
const AUTO_RETRY_DELAYS_MS = [1_500, 5_000] as const
const VIEWPORT_MARGIN_PX = 128

type ViewportRect = { top: number; bottom: number }

export type MobileBotItemViewport = {
  getRect: () => ViewportRect | null
  subscribe: (listener: () => void) => () => void
}

export const MobileBotItemViewportContext = createContext<MobileBotItemViewport | null>(null)

type MeasurableScrollView = {
  measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => void
}

/** Tracks a ScrollView's window bounds and notifies visual children when scroll or layout changes. */
export function useMobileBotItemViewportTracker() {
  const scrollRef = useRef<MeasurableScrollView | null>(null)
  const rectRef = useRef<ViewportRect | null>(null)
  const listenersRef = useRef(new Set<() => void>())
  const rafRef = useRef<number | null>(null)

  const notify = useCallback(() => {
    if (Platform.OS === 'web' || rafRef.current !== null) {
      return
    }
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      for (const listener of listenersRef.current) {
        listener()
      }
    })
  }, [])

  const measure = useCallback(() => {
    if (Platform.OS === 'web') {
      return
    }
    const node = scrollRef.current
    if (!node) {
      return
    }
    node.measureInWindow((_x, y, _width, height) => {
      if (height <= 0 || scrollRef.current !== node) {
        return
      }
      rectRef.current = { top: y, bottom: y + height }
      notify()
    })
  }, [notify])

  const ref = useCallback(
    (node: MeasurableScrollView | null) => {
      scrollRef.current = node
      if (node) {
        measure()
      } else {
        rectRef.current = null
      }
    },
    [measure]
  )

  const onScroll = useCallback(() => {
    if (Platform.OS === 'web') {
      return
    }
    if (rectRef.current === null) {
      measure()
      return
    }
    notify()
  }, [measure, notify])

  useEffect(
    () => () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    },
    []
  )

  const context = useMemo<MobileBotItemViewport>(
    () => ({
      getRect: () => rectRef.current,
      subscribe: (listener) => {
        listenersRef.current.add(listener)
        return () => {
          listenersRef.current.delete(listener)
        }
      }
    }),
    []
  )

  return { context, ref, measure, notify, onScroll }
}

function useBotItemVisualVisible(node: HostInstance | null): {
  visible: boolean
  check: () => void
} {
  const viewport = useContext(MobileBotItemViewportContext)
  const webVisible = useWebCommentImageGridVisible(viewport ? node : null)
  const [nativeVisible, setNativeVisible] = useState(false)

  const check = useCallback(() => {
    if (Platform.OS === 'web' || !viewport || !node) {
      return
    }
    const rect = viewport.getRect()
    if (!rect || typeof node.measureInWindow !== 'function') {
      return
    }
    node.measureInWindow((_x, y, _width, height) => {
      const near =
        y + height >= rect.top - VIEWPORT_MARGIN_PX && y <= rect.bottom + VIEWPORT_MARGIN_PX
      setNativeVisible((current) => (current === near ? current : near))
    })
  }, [node, viewport])

  useEffect(() => {
    if (Platform.OS === 'web' || !viewport || !node) {
      return
    }
    check()
    return viewport.subscribe(check)
  }, [check, node, viewport])

  if (!viewport) {
    return { visible: true, check }
  }
  return { visible: Platform.OS === 'web' ? webVisible : nativeVisible, check }
}

const attachmentCache = new Map<string, NativeChatVisualAttachmentDocument>()
const clientKeys = new WeakMap<RpcClient, number>()
let nextClientKey = 0

function attachmentCacheKey(client: RpcClient, path: string): string {
  let clientKey = clientKeys.get(client)
  if (clientKey === undefined) {
    nextClientKey += 1
    clientKey = nextClientKey
    clientKeys.set(client, clientKey)
  }
  return JSON.stringify([clientKey, path])
}

function rememberAttachment(key: string, doc: NativeChatVisualAttachmentDocument): void {
  attachmentCache.delete(key)
  attachmentCache.set(key, doc)
  let chars = 0
  for (const entry of attachmentCache.values()) {
    chars += entry.html.length
  }
  for (const [oldKey, entry] of attachmentCache) {
    if (attachmentCache.size <= MAX_CACHE_ENTRIES && chars <= MAX_CACHE_CHARS) {
      break
    }
    if (oldKey === key) {
      continue
    }
    attachmentCache.delete(oldKey)
    chars -= entry.html.length
  }
}

function useMobileBotItemAttachmentVisual(
  client: RpcClient,
  path: string
): { state: MobileNativeChatVisualState; retry: () => void } {
  const [state, setState] = useState<MobileNativeChatVisualState>(() => {
    const cached = attachmentCache.get(attachmentCacheKey(client, path))
    return cached
      ? {
          kind: 'ready',
          html: cached.html,
          revision: cached.revision,
          hasLocalImages: cached.hasLocalImages
        }
      : { kind: 'loading' }
  })
  const [request, setRequest] = useState({ round: 0, retriesUsed: 0 })
  const [retryInMs, setRetryInMs] = useState<number | null>(null)

  useEffect(() => {
    let disposed = false
    const key = attachmentCacheKey(client, path)
    const cached = attachmentCache.get(key)
    if (cached && request.round === 0 && request.retriesUsed === 0) {
      setState({
        kind: 'ready',
        html: cached.html,
        revision: cached.revision,
        hasLocalImages: cached.hasLocalImages
      })
      return
    }
    const abort = new AbortController()
    const reader = createMobileChatAttachmentReader(client)
    void readNativeChatVisualAttachment({ read: reader, path, signal: abort.signal }).then(
      (outcome) => {
        if (disposed) {
          return
        }
        if (outcome.ok) {
          rememberAttachment(key, outcome.document)
          setState((current) =>
            current.kind === 'ready' &&
            current.revision === outcome.document.revision &&
            current.hasLocalImages === outcome.document.hasLocalImages
              ? current
              : {
                  kind: 'ready',
                  html: outcome.document.html,
                  revision: outcome.document.revision,
                  hasLocalImages: outcome.document.hasLocalImages
                }
          )
          setRetryInMs(null)
          return
        }
        const delay =
          outcome.reason === 'unavailable' ? AUTO_RETRY_DELAYS_MS[request.retriesUsed] : undefined
        if (delay !== undefined) {
          setRetryInMs(delay)
          return
        }
        setState({ kind: 'unavailable' })
      }
    )
    return () => {
      disposed = true
      abort.abort()
    }
  }, [client, path, request])

  useEffect(() => {
    if (retryInMs === null) {
      return
    }
    const timer = setTimeout(() => {
      setRetryInMs(null)
      setRequest((current) => ({ ...current, retriesUsed: current.retriesUsed + 1 }))
    }, retryInMs)
    return () => clearTimeout(timer)
  }, [retryInMs])

  const retry = useCallback(() => {
    setState((current) => (current.kind === 'unavailable' ? { kind: 'loading' } : current))
    setRetryInMs(null)
    setRequest((current) => ({ round: current.round + 1, retriesUsed: 0 }))
  }, [])

  return { state, retry }
}

const MobileBotItemAttachmentVisual = memo(function MobileBotItemAttachmentVisual({
  client,
  path,
  title
}: {
  client: RpcClient
  path: string
  title: string
}) {
  const { state, retry } = useMobileBotItemAttachmentVisual(client, path)
  return <MobileNativeChatVisualView state={state} title={title} onRetry={retry} />
})

const NOOP = () => {}

export const MobileBotItemVisual = memo(function MobileBotItemVisual({
  directive,
  source
}: {
  directive: NativeChatVisualDirective
  source: MobileBotItemVisualSource
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const viewport = useContext(MobileBotItemViewportContext)
  const [hostNode, setHostNode] = useState<HostInstance | null>(null)
  const { visible, check } = useBotItemVisualVisible(hostNode)
  const attachmentPath = resolveNativeChatVisualAttachmentPath(source.files, directive.file)
  const title = directive.title ?? t('chat.nativeChatVisual.defaultTitle', 'Visualization')

  let content: React.JSX.Element
  if (!visible) {
    content = <View style={styles.offscreenPlaceholder} />
  } else if (attachmentPath !== null) {
    content = (
      <MobileBotItemAttachmentVisual
        key={attachmentCacheKey(source.client, attachmentPath)}
        client={source.client}
        path={attachmentPath}
        title={title}
      />
    )
  } else if (source.sessionId !== null) {
    content = (
      <MobileNativeChatVisual
        key={attachmentCacheKey(source.client, source.sessionId)}
        directive={directive}
        source={{ client: source.client, sessionId: source.sessionId }}
      />
    )
  } else {
    content = (
      <MobileNativeChatVisualView state={{ kind: 'unavailable' }} title={title} onRetry={NOOP} />
    )
  }

  if (!viewport) {
    return content
  }
  return (
    <View ref={setHostNode} onLayout={check}>
      {content}
    </View>
  )
})

export function MobileBotItemCollapsedVisualPlaceholder({
  label,
  onExpand
}: {
  label: string
  onExpand: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      onPress={onExpand}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.placeholder, pressed && pressedStyle]}
    >
      <BarChart3 size={14} color={colors.textMuted} strokeWidth={2} />
      <Text style={styles.placeholderLabel} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  )
}

export function useMobileBotItemDescriptionVisualSource(
  client: RpcClient | null,
  item: Pick<BotItem, 'chat' | 'description'> | null | undefined
): MobileBotItemVisualSource | null {
  return useMemo<MobileBotItemVisualSource | null>(
    () =>
      client && item?.description
        ? {
            client,
            sessionId: item.chat.gone ? null : item.chat.id,
            files: botItemCommentFiles(item.description).files
          }
        : null,
    [client, item?.chat.gone, item?.chat.id, item?.description]
  )
}

export function useMobileBotItemVisualRenderer(
  source: MobileBotItemVisualSource | null
): MobileNativeChatVisualRender | undefined {
  return useMemo(
    () =>
      source
        ? (directive) => <MobileBotItemVisual directive={directive} source={source} />
        : undefined,
    [source]
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  placeholder: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised,
    maxWidth: '100%'
  },
  placeholderLabel: {
    ...type.footnote,
    fontWeight: '500',
    color: colors.textPrimary,
    flexShrink: 1
  },
  offscreenPlaceholder: {
    height: MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT,
    marginBottom: spacing.sm,
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgBase
  }
}))
