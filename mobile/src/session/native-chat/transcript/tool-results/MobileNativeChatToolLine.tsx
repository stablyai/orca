import { useContext, useMemo } from 'react'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import { ChevronRight } from 'lucide-react-native'
import {
  diffFromText,
  diffFromToolCall
} from '../../../../../../src/shared/native-chat/tools/native-chat-diff'
import type { NativeChatDiffLine } from '../../../../../../src/shared/native-chat/tools/native-chat-diff'
import {
  mcpToolIdentity,
  type NativeChatWebSearchResult
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-identity'
import { nativeChatToolIconName } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-icon'
import { nativeChatToolRowVerbCopy } from './native-chat-tool-row-verb-copy'
import { nativeChatToolLineView } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-line-view'
import type {
  NativeChatToolCallBlock,
  NativeChatToolResultBlock
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileSyntaxSegments } from '../../../../components/code-presentation/MobileSyntaxSegments'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { highlightMobileCode } from '../../../../files/session-documents/mobile-file-syntax'
import { MobileNativeChatToolGlyph } from './MobileNativeChatToolIcon'
import { MobileNativeChatToolOutput } from '../message-content/MobileNativeChatFullContent'
import { useMobileNativeChatOpenedDetail } from '../../visual/mobile-native-chat-opened-detail'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import {
  TOOL_CODE_BOX_CLASS,
  TOOL_CODE_BOX_EDGE,
  TOOL_CODE_SCROLL,
  TOOL_CODE_SCROLL_CONTENT,
  TOOL_GLYPH_SIZE
} from './mobile-native-chat-tool-styles'
import { transcriptPressed, zoomedText } from '../messages/mobile-native-chat-message-styles'
import { cn, Pressable, Text as Span, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'

const TABULAR = { fontVariant: ['tabular-nums'] } as const
const CARET_OPEN = { transform: [{ rotate: '90deg' }] } as const

function toolDuration(durationMs: unknown, t: Translate): string | null {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return null
  }
  // Under a second is not worth a word on the row.
  if (durationMs < 1000) {
    return null
  }
  const totalSeconds = Math.floor(durationMs / 1000)
  const seconds = totalSeconds % 60
  const minutes = Math.floor(totalSeconds / 60)
  if (totalSeconds < 60) {
    return t('chat.nativeChatToolLine.durationSeconds', '{{seconds}}s', { seconds })
  }
  if (minutes < 60) {
    return t('chat.nativeChatToolLine.durationMinutes', '{{minutes}}m {{seconds}}s', {
      minutes,
      seconds
    })
  }
  return t('chat.nativeChatToolLine.durationHours', '{{hours}}h {{minutes}}m {{seconds}}s', {
    hours: Math.floor(minutes / 60),
    minutes: minutes % 60,
    seconds
  })
}

function SearchResults({
  results,
  fontScale
}: {
  results: NativeChatWebSearchResult[]
  fontScale: number
}): React.JSX.Element {
  const openLink = useContext(MarkdownLinkHandlerContext)
  return (
    <View className={cn(TOOL_CODE_BOX_CLASS, 'gap-0.5 p-2')} style={TOOL_CODE_BOX_EDGE}>
      {results.map((hit) => (
        <Text
          key={hit.url}
          variant="mono"
          className="underline"
          style={zoomedText('mono', fontScale)}
          numberOfLines={1}
          onPress={() => openLink(hit.url)}
          accessibilityRole="link"
        >
          {hit.title}
          {hit.title !== hit.url ? (
            <Span className="text-muted-foreground no-underline">{`  ${hit.url}`}</Span>
          ) : null}
        </Text>
      ))}
    </View>
  )
}

function DiffView({ lines, fontScale }: { lines: NativeChatDiffLine[]; fontScale: number }) {
  const colors = useMobileColors()
  const zoom = zoomedText('mono', fontScale)
  return (
    <View className={cn(TOOL_CODE_BOX_CLASS, 'p-2')} style={TOOL_CODE_BOX_EDGE}>
      {lines.map((line, index) => (
        <Text
          key={index}
          variant="mono"
          tone={line.kind === 'meta' ? 'muted' : 'foreground'}
          style={[
            line.kind === 'add' && {
              color: colors.chatDiffAdded,
              backgroundColor: colors.diffAddedBg
            },
            line.kind === 'del' && {
              color: colors.chatDiffRemoved,
              backgroundColor: colors.diffDeletedBg
            },
            zoom
          ]}
        >
          {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
          {line.text}
        </Text>
      ))}
    </View>
  )
}

// Defer output diff/highlight work until its row opens.
function ToolLineDetail({
  call,
  body,
  fullCommand,
  commandLanguage,
  results,
  fontScale,
  disclosureKey,
  memberId
}: {
  call: NativeChatToolCallBlock | undefined
  body: NativeChatToolResultBlock | undefined
  fullCommand: string | null
  commandLanguage: string | null
  results: NativeChatWebSearchResult[]
  fontScale: number
  disclosureKey?: string
  memberId?: string
}): React.JSX.Element {
  const diff = call
    ? diffFromToolCall(call.name, call.input)
    : body
      ? diffFromText(body.output)
      : null
  const command = useMemo(
    () =>
      !diff && fullCommand && commandLanguage
        ? highlightMobileCode(fullCommand, commandLanguage).segments
        : null,
    [diff, fullCommand, commandLanguage]
  )
  const onLayout = useMobileNativeChatOpenedDetail()
  return (
    <View className="ml-8 gap-2 py-1" onLayout={onLayout}>
      {results.length > 0 ? <SearchResults results={results} fontScale={fontScale} /> : null}
      {diff ? <DiffView lines={diff} fontScale={fontScale} /> : null}
      {!diff && fullCommand ? (
        <View className={TOOL_CODE_BOX_CLASS} style={TOOL_CODE_BOX_EDGE}>
          <MobileNativeChatOwnedScrollView
            rootIdentity={`${memberId ?? call?.callId ?? 'detail'}:command`}
            positionKey={`${disclosureKey ?? call?.callId ?? 'detail'}:command`}
            style={TOOL_CODE_SCROLL}
            contentContainerStyle={TOOL_CODE_SCROLL_CONTENT}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
          >
            <Text
              selectable={INLINE_TEXT_SELECTION}
              variant="mono"
              style={zoomedText('mono', fontScale)}
            >
              {command ? <MobileSyntaxSegments segments={command} /> : fullCommand}
            </Text>
          </MobileNativeChatOwnedScrollView>
        </View>
      ) : null}
      {body ? (
        <MobileNativeChatToolOutput
          body={body}
          fontScale={fontScale}
          rootIdentity={`${memberId ?? body.callId ?? 'detail'}:output`}
          positionKey={`${disclosureKey ?? body.callId ?? 'detail'}:output`}
        />
      ) : null}
    </View>
  )
}

export function MobileNativeChatToolLine({
  memberId,
  block,
  result,
  disclosureKey,
  fontScale
}: {
  memberId?: string
  block: NativeChatToolCallBlock | NativeChatToolResultBlock
  result?: NativeChatToolResultBlock
  disclosureKey?: string
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  const onOpenFile = useMobileNativeChatOpenFile()
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useMobileNativeChatDisclosure(disclosureKey, false)
  const { call, label, body, resultPreview, failed, results, hasDetail } = useMemo(
    () => nativeChatToolLineView(block, result),
    [block, result]
  )
  const commandDetail = label?.commandDetail ?? null
  const verb = label?.verb ? nativeChatToolRowVerbCopy(t)[label.verb] : null
  const commandAlone = label?.command === true && verb !== null && label.target.length > 0
  const mcp = call ? mcpToolIdentity(call.name, call.mcpIdentity) : null
  const name = call
    ? mcp
      ? `${mcp.server} / ${mcp.tool}`
      : call.name
    : t('chat.nativeChatToolLine.result', 'Result')
  const target = label ? label.target : resultPreview
  const filePath = label?.filePath ?? null
  const zoom = zoomedText('footnote', fontScale)
  const iconSize = TOOL_GLYPH_SIZE * fontScale
  // Success is the norm, so only a failing exit code is shown.
  const exitCode =
    call && Number.isSafeInteger(call.exitCode) && call.exitCode !== 0 ? call.exitCode : undefined
  const duration = call ? toolDuration(call.durationMs, t) : null

  return (
    <View testID={memberId}>
      <View className="min-h-8 flex-row items-center gap-2">
        <Pressable
          className="min-h-8 min-w-0 flex-1 flex-row items-center gap-2"
          style={({ pressed }) => pressed && transcriptPressed}
          onPress={() => hasDetail && setExpanded(!expanded)}
          disabled={!hasDetail}
          accessibilityRole="button"
          accessibilityState={hasDetail ? { expanded } : undefined}
        >
          <View className="w-6 items-center justify-center">
            {call ? (
              <MobileNativeChatToolGlyph
                name={nativeChatToolIconName(call.name, call.mcpIdentity, call.input)}
                size={iconSize}
                color={failed ? colors.dangerText : colors.mutedForeground}
              />
            ) : null}
          </View>
          {commandAlone ? null : (
            <Text
              variant="footnote"
              tone="muted"
              className={verb ? 'shrink-0' : 'max-w-[60%] shrink-0'}
              style={zoom}
              numberOfLines={1}
            >
              {verb ?? name}
            </Text>
          )}
          {target ? (
            <Text
              variant="footnote"
              className={filePath && onOpenFile ? 'shrink underline' : 'shrink'}
              style={zoom}
              numberOfLines={1}
              onPress={filePath && onOpenFile ? () => onOpenFile(filePath) : undefined}
              suppressHighlighting={!(filePath && onOpenFile)}
              accessibilityRole={filePath && onOpenFile ? 'link' : undefined}
            >
              {target}
            </Text>
          ) : null}
          {/* Held at the row's right edge, so the carets of a run line up in one column. */}
          <View className="ml-auto flex-row items-center gap-2 pl-2">
            {exitCode !== undefined ? (
              <Text variant="footnote" tone="danger" style={[TABULAR, zoom]}>
                {t('chat.nativeChatToolLine.exitCode', 'exit {{exitCode}}', { exitCode })}
              </Text>
            ) : null}
            {duration ? (
              <Text variant="footnote" tone="muted" style={[TABULAR, zoom]}>
                {duration}
              </Text>
            ) : null}
            {hasDetail ? (
              <View style={expanded ? CARET_OPEN : undefined}>
                <ChevronRight
                  size={16 * fontScale}
                  color={colors.mutedForeground}
                  strokeWidth={ICON_STROKE}
                />
              </View>
            ) : null}
          </View>
        </Pressable>
      </View>
      {hasDetail && expanded ? (
        <ToolLineDetail
          memberId={memberId}
          disclosureKey={disclosureKey}
          call={call}
          body={body}
          fullCommand={commandDetail}
          commandLanguage={label?.commandLanguage ?? null}
          results={results}
          fontScale={fontScale}
        />
      ) : null}
    </View>
  )
}
