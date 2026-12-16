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
import {
  nativeChatToolCategory,
  nativeChatToolIconName
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-icon'
import { nativeChatToolRowVerbCopy } from './native-chat-tool-row-verb-copy'
import { nativeChatToolLineView } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-line-view'
import { nativeChatPlainCommandInput } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-input-text'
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
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import {
  MobileNativeChatStepOutputNotice,
  MobileNativeChatSubagentStepDetail
} from './MobileNativeChatSubagentStepDetail'
import { useMobileNativeChatFullToolOutput } from './use-mobile-native-chat-full-tool-output'
import { agentJournalToolCallLifecycle } from '../../../../../../src/shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import { TOOL_GLYPH_SIZE, toolStylesSheet, toolType } from './mobile-native-chat-tool-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileNativeChatOpenFile } from '../../links/mobile-native-chat-open-file-context'
import { useThemedStyles } from '../../../../theme/themed-styles'
import {
  mobileNativeChatStepCommandDetail,
  mobileNativeChatStepDescription,
  mobileNativeChatStepDuration,
  mobileNativeChatStepExitCode,
  mobileNativeChatStepHasHiddenCommand,
  mobileNativeChatSubagentReport,
  mobileNativeChatTidyCommand
} from './mobile-native-chat-step-words'

function subagentPrompt(input: unknown): string | null {
  const prompt =
    typeof input === 'object' && input !== null && 'prompt' in input ? input.prompt : null
  return typeof prompt === 'string' && prompt.trim() ? prompt.trim() : null
}

const CLIPPED_MARKER = /^…\s*\(\d[\d,.]*\s*\w*\)$/
const ERROR_LINE = /\b(?:FAIL|ERR!?|Error|error|fatal|failed|cannot|No such file)\b|✗|×/

/** A failed step's error, from the output the phone holds: its last line that names an error, else its
 *  last line. A long output is only its head plus a "… (2143 bytes)" marker, whose last line is just
 *  where the cut fell, so then only a line that names an error is shown. */
function failureLine(output: string | undefined): string | null {
  const all = (output ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const clipped = all.some((line) => CLIPPED_MARKER.test(line))
  const lines = all.filter((line) => !CLIPPED_MARKER.test(line))
  return (
    lines.findLast((line) => ERROR_LINE.test(line)) ?? (clipped ? null : (lines.at(-1) ?? null))
  )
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
  const t = useMobileTranslation()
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
      {inSheet && !diff && fullCommand ? (
        <Text style={[styles.sheetSection, toolType(fontScale).meta]}>
          {t('chat.toolSheet.command', 'Command')}
        </Text>
      ) : null}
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
      {inSheet && body && !diff ? (
        <Text style={[styles.sheetSection, toolType(fontScale).meta]}>
          {t('chat.toolSheet.output', 'Output')}
        </Text>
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
  // The row says what the step was for, so its sheet always carries the full command itself.
  const commandDetail = mobileNativeChatStepCommandDetail(label)
  // Only a command written as one string is copied: an argv joined for show would lose its boundaries.
  const plainCommand = call && label?.command ? nativeChatPlainCommandInput(call.input) : null
  // As written: a trailing escaped space is part of the command.
  const copyCommand = plainCommand?.trim() ? plainCommand : null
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
  // Mobile swaps a shell command for its description or tidied line, so keep the sheet openable
  // whenever the collapsed row doesn't already show the whole command.
  const canOpenDetail =
    hasDetail || mobileNativeChatStepHasHiddenCommand({ commandDetail, description, target })
  const exitCode = mobileNativeChatStepExitCode(call?.exitCode)
  const filePath = label?.filePath ?? null
  // One target per row: the file opens from the step's sheet, or from the row when it has nothing else.
  const openFile = filePath && onOpenFile ? () => onOpenFile(filePath) : undefined
  const type = toolType(fontScale)
  // The right column's state and time use the caption size every row's value column uses.
  const valueType = chatMetaType(fontScale)
  const iconSize = TOOL_GLYPH_SIZE * fontScale
  const duration = call ? mobileNativeChatStepDuration(call.durationMs, t) : null
  // A subagent's step reads as its assignment and its whole answer, without the frame Claude hands back.
  const spawnsAgent =
    call !== undefined &&
    nativeChatToolCategory(call.name, call.mcpIdentity, call.input) === 'subAgentActivity'
  // Read whole once the sheet opens, so Copy output copies what the step printed, not its clipped head.
  const sheetOutput = useMobileNativeChatFullToolOutput(body, sheetOpen)
  const subagent =
    call && spawnsAgent
      ? {
          prompt: subagentPrompt(call.input),
          answer: sheetOutput.text ? mobileNativeChatSubagentReport(sheetOutput.text) : null
        }
      : null
  // Once read whole, the sheet shows what Copy output copies, with no second read of its own.
  const shownBody =
    body && sheetOutput.whole && sheetOutput.text !== null
      ? { ...body, output: sheetOutput.text, fullOutputItemId: undefined }
      : body
  const lifecycle = call ? agentJournalToolCallLifecycle(call) : undefined
  const status = failed
    ? 'failed'
    : lifecycle === 'running'
      ? 'running'
      : lifecycle === 'interrupted'
        ? 'stopped'
        : body || lifecycle === 'completed'
          ? 'done'
          : null
  const failure = failed ? failureLine(body?.output) : null

  return (
    <View testID={memberId}>
      <View style={styles.line}>
        <Pressable
          style={({ pressed }) => [styles.line, styles.cardToggle, pressed && pressedStyle]}
          // A step's command and output open in a sheet: one scroll per gesture, none in the chat.
          onPress={() => (canOpenDetail ? setSheetOpen(true) : openFile ? openFile() : undefined)}
          disabled={!canOpenDetail && !openFile}
          accessibilityRole="button"
          accessibilityHint={
            canOpenDetail
              ? t('chat.nativeChatToolLine.opensDetails', 'Opens its details')
              : undefined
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
                label?.command && !description && styles.lineCommand
              ]}
              numberOfLines={1}
            >
              {target}
            </Text>
          ) : null}
          {/* Held at the row's right edge, so the carets of a run line up in one column. */}
          <View style={styles.lineTrailing}>
            {failed || (exitCode !== undefined && lifecycle !== 'interrupted') ? (
              <Text style={[styles.lineMeta, valueType, styles.errorText]}>
                {exitCode !== undefined
                  ? t('chat.toolSheet.exitCode', 'exit {{value0}}', { value0: exitCode })
                  : t('chat.eventRow.failedValue', 'failed')}
              </Text>
            ) : duration ? (
              <Text style={[styles.lineMeta, valueType]}>{duration}</Text>
            ) : null}
            {canOpenDetail ? (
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
      {canOpenDetail ? (
        <MobileNativeChatToolLineSheet
          visible={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title={description ?? [verb ?? name, target].filter(Boolean).join(' ')}
          status={status}
          duration={duration}
          exitCode={call?.exitCode}
          command={copyCommand}
          output={subagent ? subagent.answer : sheetOutput.text}
          outputLoading={sheetOutput.loading}
          openFile={openFile}
          copyOutputLabel={subagent ? t('chat.toolSheet.copyAnswer', 'Copy answer') : undefined}
        >
          {subagent ? (
            <MobileNativeChatSubagentStepDetail
              prompt={subagent.prompt}
              answer={subagent.answer}
              output={sheetOutput}
              fontScale={fontScale}
            />
          ) : (
            <>
              <ToolLineDetail
                memberId={memberId}
                disclosureKey={disclosureKey}
                call={call}
                body={shownBody}
                fullCommand={commandDetail}
                commandLanguage={label?.commandLanguage ?? null}
                results={results}
                fontScale={fontScale}
                inSheet
              />
              {/* The output box offers its own retry, so only the host's cut needs saying here. */}
              <MobileNativeChatStepOutputNotice
                output={{ ...sheetOutput, headOnly: false }}
                fontScale={fontScale}
              />
            </>
          )}
        </MobileNativeChatToolLineSheet>
      ) : null}
    </View>
  )
}
