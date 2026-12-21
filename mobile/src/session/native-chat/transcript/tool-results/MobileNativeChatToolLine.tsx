import { memo, useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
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
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatToolGlyph } from './MobileNativeChatToolIcon'
import {
  MobileNativeChatLaunchedTaskResult,
  useMobileNativeChatLaunchedTask,
  type MobileNativeChatLaunchedTaskValue
} from './mobile-native-chat-launched-tasks'
import { MobileNativeChatToolLineSheet } from './MobileNativeChatToolLineSheet'
import { ToolLineDetail } from './MobileNativeChatToolLineDetail'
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
  mobileNativeChatLoadedSkill,
  mobileNativeChatStepCommandDetail,
  mobileNativeChatStepDescription,
  mobileNativeChatStepDuration,
  mobileNativeChatStepExitCode,
  mobileNativeChatStepHasHiddenCommand,
  mobileNativeChatSubagentReport
} from './mobile-native-chat-step-words'
import { nativeChatTidyCommand } from '../../../../../../src/shared/native-chat/tools/native-chat-tidy-command'
import { nativeChatToolOutputText } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-output'

function subagentPrompt(input: unknown): string | null {
  if (typeof input !== 'object' || input === null) {
    return null
  }
  // Claude sends `prompt`; Antigravity's invoke_subagent sends `Prompt`.
  const prompt = 'prompt' in input ? input.prompt : 'Prompt' in input ? input.Prompt : null
  return typeof prompt === 'string' && prompt.trim() ? prompt.trim() : null
}

const CLIPPED_MARKER = /^…\s*\(\d[\d,.]*\s*\w*\)$/
const ERROR_LINE = /\b(?:FAIL|ERR!?|Error|error|fatal|failed|cannot|No such file)\b|✗|×/

/** A failed step's error, from the output the phone holds: its last line that names an error, else its
 *  last line. A long output is only its head plus a "… (2143 bytes)" marker, whose last line is just
 *  where the cut fell, so then only a line that names an error is shown. */
function failureLine(output: string | undefined): string | null {
  const all = nativeChatToolOutputText(output ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  const clipped = all.some((line) => CLIPPED_MARKER.test(line))
  const lines = all.filter((line) => !CLIPPED_MARKER.test(line))
  return (
    lines.findLast((line) => ERROR_LINE.test(line)) ?? (clipped ? null : (lines.at(-1) ?? null))
  )
}

/** Mounted only while open or animating closed so closed steps carry no sheet hooks or store listeners. */
function MobileNativeChatToolLineSheetHost({
  visible,
  onClose,
  onAfterClose,
  title,
  status,
  duration,
  call,
  body,
  commandDetail,
  commandLanguage,
  copyCommand,
  results,
  openFile,
  memberId,
  disclosureKey,
  taskResult,
  fontScale
}: {
  visible: boolean
  onClose: () => void
  onAfterClose: () => void
  title: string
  status: 'running' | 'done' | 'failed' | 'stopped' | null
  duration: string | null
  call: NativeChatToolCallBlock | undefined
  body: NativeChatToolResultBlock | undefined
  commandDetail: string | null
  commandLanguage: string | null
  copyCommand: string | null
  results: NativeChatWebSearchResult[]
  openFile?: () => void
  memberId?: string
  disclosureKey?: string
  taskResult: MobileNativeChatLaunchedTaskValue['result'] | null
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  // A subagent's step reads as its assignment and its whole answer, without the frame Claude hands back.
  const spawnsAgent =
    call !== undefined &&
    nativeChatToolCategory(call.name, call.mcpIdentity, call.input) === 'subAgentActivity'
  // Read whole once the sheet opens, so Copy output copies what the step printed, not its clipped head.
  const sheetOutput = useMobileNativeChatFullToolOutput(body, visible, status)
  const subagent =
    call && spawnsAgent
      ? {
          prompt: subagentPrompt(call.input),
          answer: sheetOutput.text ? mobileNativeChatSubagentReport(sheetOutput.text) : null
        }
      : null
  return (
    <MobileNativeChatToolLineSheet
      visible={visible}
      onClose={onClose}
      onAfterClose={onAfterClose}
      title={title}
      status={status}
      duration={duration}
      exitCode={call?.exitCode}
      command={copyCommand}
      output={subagent ? (taskResult?.output ?? subagent.answer) : sheetOutput.text}
      outputLoading={sheetOutput.loading}
      openFile={openFile}
      copyOutputLabel={subagent ? t('chat.toolSheet.copyAnswer', 'Copy answer') : undefined}
    >
      {subagent ? (
        <>
          <MobileNativeChatSubagentStepDetail
            prompt={subagent.prompt}
            answer={subagent.answer}
            output={sheetOutput}
            fontScale={fontScale}
          />
          {/* A subagent that outlived its turn reports here, as a handed-off command does. */}
          {taskResult ? (
            <MobileNativeChatLaunchedTaskResult result={taskResult} fontScale={fontScale} />
          ) : null}
        </>
      ) : (
        <>
          <ToolLineDetail
            memberId={memberId}
            disclosureKey={disclosureKey}
            call={call}
            body={body}
            fullCommand={commandDetail}
            commandLanguage={commandLanguage}
            results={results}
            fontScale={fontScale}
            inSheet
            fullOutput={sheetOutput}
          />
          {/* The output box offers its own retry, so only the host's cut needs saying here. */}
          <MobileNativeChatStepOutputNotice
            output={{ ...sheetOutput, headOnly: false }}
            fontScale={fontScale}
          />
          {taskResult ? (
            <MobileNativeChatLaunchedTaskResult result={taskResult} fontScale={fontScale} />
          ) : null}
        </>
      )}
    </MobileNativeChatToolLineSheet>
  )
}

export const MobileNativeChatToolLine = memo(function MobileNativeChatToolLine({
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
  const [sheet, setSheet] = useState<'closed' | 'open' | 'closing'>('closed')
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
  const mcp = call ? mcpToolIdentity(call.name, call.mcpIdentity) : null
  const name = call
    ? mcp
      ? `${mcp.server} / ${mcp.tool}`
      : call.name
    : t('chat.nativeChatToolLine.result', 'Result')
  // A shell step says what it was for, and a skill which one it loaded, never its raw input. Without a
  // description, a command is cut to what it runs; the whole command is in the details.
  const skill = call ? mobileNativeChatLoadedSkill(call.name, call.input) : null
  const description =
    call && label?.command
      ? mobileNativeChatStepDescription(call.input)
      : skill
        ? t('chat.nativeChatToolLine.loadedSkill', 'Loaded {{value0}} skill', { value0: skill })
        : null
  const target = description
    ? description
    : label
      ? label.command
        ? nativeChatTidyCommand(label.target)
        : label.target
      : resultPreview
  const commandAlone = label?.command === true && verb !== null && target.length > 0
  // Mobile swaps a shell command for its description or tidied line, so keep the sheet openable
  // whenever the collapsed row doesn't already show the whole command.
  // A step that left a task running reads as that task: its row says how the task stands.
  const task = useMobileNativeChatLaunchedTask(call?.callId, t)
  const taskTold = Boolean(task?.result.sentence || task?.result.output || task?.result.path)
  const canOpenDetail =
    hasDetail ||
    taskTold ||
    mobileNativeChatStepHasHiddenCommand({ commandDetail, description, target })
  const exitCode = mobileNativeChatStepExitCode(call?.exitCode)
  const filePath = label?.filePath ?? null
  // One target per row: the file opens from the step's sheet, or from the row when it has nothing else.
  const openFile = filePath && onOpenFile ? () => onOpenFile(filePath) : undefined
  const type = toolType(fontScale)
  // The right column's state and time use the caption size every row's value column uses.
  const valueType = chatMetaType(fontScale)
  const iconSize = TOOL_GLYPH_SIZE * fontScale
  const duration = call ? mobileNativeChatStepDuration(call.durationMs, t) : null
  const lifecycle = call ? agentJournalToolCallLifecycle(call) : undefined
  const status = failed
    ? 'failed'
    : lifecycle === 'running' || task?.running
      ? 'running'
      : lifecycle === 'interrupted' || task?.stopped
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
          onPress={() => (canOpenDetail ? setSheet('open') : openFile ? openFile() : undefined)}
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
            ) : lifecycle === 'interrupted' ? (
              <Text style={[styles.lineMeta, valueType]}>
                {t('chat.subagentGroup.stateStopped', 'stopped')}
              </Text>
            ) : task ? (
              <Text style={[styles.lineMeta, valueType]}>{task.words}</Text>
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
      {canOpenDetail && sheet !== 'closed' ? (
        <MobileNativeChatToolLineSheetHost
          visible={sheet === 'open'}
          onClose={() => setSheet('closing')}
          onAfterClose={() => setSheet((current) => (current === 'closing' ? 'closed' : current))}
          title={description ?? [verb ?? name, target].filter(Boolean).join(' ')}
          status={status}
          duration={duration}
          call={call}
          body={body}
          commandDetail={commandDetail}
          commandLanguage={label?.commandLanguage ?? null}
          copyCommand={copyCommand}
          results={results}
          openFile={openFile}
          memberId={memberId}
          disclosureKey={disclosureKey}
          taskResult={task?.result ?? null}
          fontScale={fontScale}
        />
      ) : null}
    </View>
  )
})
