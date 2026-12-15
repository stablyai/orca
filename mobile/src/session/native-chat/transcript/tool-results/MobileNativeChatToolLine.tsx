import { useContext, useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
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
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { highlightMobileCode } from '../../../../files/session-documents/mobile-file-syntax'
import { MobileNativeChatToolGlyph } from './MobileNativeChatToolIcon'
import { MobileNativeChatToolOutput } from '../message-content/MobileNativeChatFullContent'
import { useMobileNativeChatOpenedDetail } from '../../visual/mobile-native-chat-opened-detail'
import { MobileNativeChatToolLineSheet } from './MobileNativeChatToolLineSheet'
import { TOOL_GLYPH_SIZE, toolStylesSheet, toolType } from './mobile-native-chat-tool-styles'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { useThemedStyles } from '../../../../theme/themed-styles'
import {
  mobileNativeChatStepDescription,
  mobileNativeChatTidyCommand
} from './mobile-native-chat-step-words'

/** A failed step's last line of output, where its error usually is. */
function lastOutputLine(output: string | undefined): string | null {
  return (
    output
      ?.split('\n')
      .map((line) => line.trim())
      .findLast((line) => line.length > 0) ?? null
  )
}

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
  const styles = useThemedStyles(toolStylesSheet)
  const type = toolType(fontScale).meta
  const openLink = useContext(MarkdownLinkHandlerContext)
  return (
    <View style={[styles.codeBox, styles.searchResults]}>
      {results.map((hit) => (
        <Text
          key={hit.url}
          style={[styles.codeText, styles.searchHit, type]}
          numberOfLines={1}
          onPress={() => openLink(hit.url)}
          accessibilityRole="link"
        >
          {hit.title}
          {hit.title !== hit.url ? <Text style={styles.searchUrl}>{`  ${hit.url}`}</Text> : null}
        </Text>
      ))}
    </View>
  )
}

function DiffView({ lines, fontScale }: { lines: NativeChatDiffLine[]; fontScale: number }) {
  const styles = useThemedStyles(toolStylesSheet)
  const type = toolType(fontScale).code
  return (
    <View style={styles.codeBox}>
      {lines.map((line, index) => (
        <Text
          key={index}
          style={[
            styles.codeText,
            type,
            line.kind === 'add' && styles.diffAdd,
            line.kind === 'del' && styles.diffDel,
            line.kind === 'meta' && styles.diffMeta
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
export function ToolLineDetail({
  call,
  body,
  fullCommand,
  commandLanguage,
  results,
  fontScale,
  disclosureKey,
  memberId,
  inSheet = false
}: {
  call: NativeChatToolCallBlock | undefined
  body: NativeChatToolResultBlock | undefined
  fullCommand: string | null
  commandLanguage: string | null
  results: NativeChatWebSearchResult[]
  fontScale: number
  disclosureKey?: string
  memberId?: string
  /** In the step's sheet it spans the sheet, not the transcript's text column. */
  inSheet?: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(toolStylesSheet)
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
  const type = toolType(fontScale).code
  const onLayout = useMobileNativeChatOpenedDetail()
  return (
    <View style={[styles.detail, inSheet && styles.detailInSheet]} onLayout={onLayout}>
      {results.length > 0 ? <SearchResults results={results} fontScale={fontScale} /> : null}
      {diff ? <DiffView lines={diff} fontScale={fontScale} /> : null}
      {!diff && fullCommand ? (
        <MobileNativeChatOwnedScrollView
          rootIdentity={`${memberId ?? call?.callId ?? 'detail'}:command`}
          positionKey={`${disclosureKey ?? call?.callId ?? 'detail'}:command`}
          style={[styles.codeBox, styles.codeScroll]}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
        >
          <Text selectable={INLINE_TEXT_SELECTION} style={[styles.codeText, type]}>
            {command ? <MobileSyntaxSegments segments={command} /> : fullCommand}
          </Text>
        </MobileNativeChatOwnedScrollView>
      ) : null}
      {body ? (
        <MobileNativeChatToolOutput
          body={body}
          type={type}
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
  const styles = useThemedStyles(toolStylesSheet)
  const colors = useMobileColors()
  const onOpenFile = useMobileNativeChatOpenFile()
  const t = useMobileTranslation()
  const [sheetOpen, setSheetOpen] = useState(false)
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
  // A shell step says what it was for; its command is in the details. Without a description, the
  // command is cut to what it runs.
  const description = call && label?.command ? mobileNativeChatStepDescription(call.input) : null
  const target = description
    ? description
    : label
      ? label.command
        ? mobileNativeChatTidyCommand(label.target)
        : label.target
      : resultPreview
  const filePath = label?.filePath ?? null
  const type = toolType(fontScale)
  const iconSize = TOOL_GLYPH_SIZE * fontScale
  const duration = call ? toolDuration(call.durationMs, t) : null
  const failure = failed ? lastOutputLine(body?.output) : null

  return (
    <View testID={memberId}>
      <View style={styles.line}>
        <Pressable
          style={({ pressed }) => [styles.line, styles.cardToggle, pressed && pressedStyle]}
          // A step's command and output open in a sheet: one scroll per gesture, none in the chat.
          onPress={() => hasDetail && setSheetOpen(true)}
          disabled={!hasDetail}
          accessibilityRole="button"
          accessibilityHint={
            hasDetail ? t('chat.nativeChatToolLine.opensDetails', 'Opens its details') : undefined
          }
        >
          <View style={styles.iconSlot}>
            {call ? (
              <MobileNativeChatToolGlyph
                name={
                  failed ? 'alert' : nativeChatToolIconName(call.name, call.mcpIdentity, call.input)
                }
                size={iconSize}
                color={failed ? colors.statusRed : colors.textMuted}
              />
            ) : null}
          </View>
          {commandAlone || description ? null : (
            <Text style={[styles.lineWord, type.row, !verb && styles.lineName]} numberOfLines={1}>
              {verb ?? name}
            </Text>
          )}
          {target ? (
            <Text
              style={[
                styles.lineTarget,
                type.row,
                label?.command && !description && styles.lineCommand,
                filePath && onOpenFile && styles.lineLink
              ]}
              numberOfLines={1}
              onPress={filePath && onOpenFile ? () => onOpenFile(filePath) : undefined}
              suppressHighlighting={!(filePath && onOpenFile)}
              accessibilityRole={filePath && onOpenFile ? 'link' : undefined}
            >
              {target}
            </Text>
          ) : null}
          {/* Held at the row's right edge, so the carets of a run line up in one column. */}
          <View style={styles.lineTrailing}>
            {failed ? (
              <Text style={[styles.lineMeta, type.meta, styles.errorText]}>
                {t('chat.eventRow.failedValue', 'failed')}
              </Text>
            ) : duration ? (
              <Text style={[styles.lineMeta, type.meta]}>{duration}</Text>
            ) : null}
            {hasDetail ? (
              <ChevronRight size={14 * fontScale} color={colors.textMuted} strokeWidth={2} />
            ) : null}
          </View>
        </Pressable>
      </View>
      {failure ? (
        <Text style={[styles.failureLine, type.code]} numberOfLines={1}>
          {failure}
        </Text>
      ) : null}
      {hasDetail ? (
        <MobileNativeChatToolLineSheet
          visible={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title={description ?? [verb ?? name, target].filter(Boolean).join(' ')}
          failed={failed}
          duration={duration}
          exitCode={call?.exitCode}
          command={commandDetail}
          output={body?.output ?? null}
        >
          <ToolLineDetail
            memberId={memberId}
            disclosureKey={disclosureKey}
            call={call}
            body={body}
            fullCommand={commandDetail}
            commandLanguage={label?.commandLanguage ?? null}
            results={results}
            fontScale={fontScale}
            inSheet
          />
        </MobileNativeChatToolLineSheet>
      ) : null}
    </View>
  )
}
