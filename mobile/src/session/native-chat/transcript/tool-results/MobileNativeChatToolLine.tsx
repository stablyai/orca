import {
  nativeChatCodexApprovalLabel,
  nativeChatCodexApprovals
} from '../../../../../../src/shared/native-chat/tools/native-chat-codex-approvals'
import { memo, useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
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
import { nativeChatCommandLanguage } from '../../../../../../src/shared/native-chat/tools/native-chat-command-language'
import {
  nativeChatFullCommand,
  nativeChatPlainCommandInput
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-input-text'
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
  mobileNativeChatStepDuration,
  mobileNativeChatStepExitCode,
  mobileNativeChatStepHasHiddenCommand,
  mobileNativeChatSubagentReport
} from './mobile-native-chat-step-words'
import { truncateToolDetail } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-summary'

function subagentPrompt(input: unknown): string | null {
  if (typeof input !== 'object' || input === null) {
    return null
  }
  // Claude sends `prompt`; Antigravity's invoke_subagent sends `Prompt`.
  const prompt = 'prompt' in input ? input.prompt : 'Prompt' in input ? input.Prompt : null
  return typeof prompt === 'string' && prompt.trim() ? prompt.trim() : null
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
  const approvals = nativeChatCodexApprovals(call)
  const duration = call ? mobileNativeChatStepDuration(call.durationMs, t) : null
  const hasExecutionDetails =
    duration !== null || mobileNativeChatStepExitCode(call?.exitCode) !== undefined
  // Codex can classify a quiet shell command as a read, search or listing.
  const quietExecution =
    !label?.command && !hasDetail && hasExecutionDetails && typeof call?.input === 'object'
  // Only a command written as one string is copied: an argv joined for show would lose its boundaries.
  const plainCommand =
    call && (label?.command || quietExecution) ? nativeChatPlainCommandInput(call.input) : null
  // As written: a trailing escaped space is part of the command.
  const copyCommand = plainCommand?.trim() ? plainCommand : null
  const commandDetail = mobileNativeChatStepCommandDetail(label)
  const verb = label?.verb ? nativeChatToolRowVerbCopy(t)[label.verb] : null
  const mcp = call ? mcpToolIdentity(call.name, call.mcpIdentity) : null
  const name = call
    ? mcp
      ? `${mcp.server} / ${mcp.tool}`
      : call.name
    : t('chat.nativeChatToolLine.result', 'Result')
  // A skill's step says which one it loaded, never its raw input.
  const skill = call ? mobileNativeChatLoadedSkill(call.name, call.input) : null
  const description = label?.described
    ? label.target
    : skill
      ? t('chat.nativeChatToolLine.loadedSkill', 'Loaded {{value0}} skill', { value0: skill })
      : null
  const target = description ?? label?.target ?? resultPreview
  const commandAlone = label?.command === true && verb !== null && target.length > 0
  // A step that left a task running reads as that task: its row says how the task stands.
  const task = useMobileNativeChatLaunchedTask(call?.callId, t)
  const taskTold = Boolean(task?.result.sentence || task?.result.output || task?.result.path)
  // A quiet command may still have hidden text or an exit code and duration to show.
  const canOpenDetail =
    hasDetail ||
    Boolean(approvals?.length) ||
    taskTold ||
    (hasExecutionDetails && (label?.fullCommand ?? copyCommand) !== null) ||
    mobileNativeChatStepHasHiddenCommand({ commandDetail, description, target })
  const filePath = label?.filePath ?? null
  // One target per row: the file opens from the step's sheet, or from the row when it has nothing else.
  const openFile = filePath && onOpenFile ? () => onOpenFile(filePath) : undefined
  const type = toolType(fontScale)
  const iconSize = TOOL_GLYPH_SIZE * fontScale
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

  return (
    <View testID={memberId}>
      <View style={styles.line}>
        <Pressable
          style={({ pressed }) => [styles.line, styles.cardToggle, pressed && pressedStyle]}
          // A step's command and output open in a sheet: one scroll per gesture, none in the chat.
          onPress={() => (canOpenDetail ? setSheet('open') : openFile ? openFile() : undefined)}
          disabled={!canOpenDetail && !openFile}
          accessibilityRole="button"
          accessibilityValue={
            label?.fullCommand && label.fullCommand !== target
              ? { text: truncateToolDetail(label.fullCommand) }
              : undefined
          }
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
          {/* One sentence, one colour: what the step did; its detail is in the sheet. */}
          <Text style={[styles.lineTarget, type.row]} numberOfLines={1}>
            {commandAlone || description
              ? target
              : [verb ?? name, target].filter(Boolean).join(' ')}
          </Text>
          {approvals?.length ? (
            <Text style={[styles.lineMeta, type.meta]} numberOfLines={1}>
              {nativeChatCodexApprovalLabel(t)}
            </Text>
          ) : null}
          {/* A failure, a stop, or a task still going keeps its own status. */}
          {failed || lifecycle === 'interrupted' || task ? (
            <View style={styles.lineTrailing}>
              <Text style={[styles.lineMeta, type.row, failed && styles.errorText]}>
                {failed
                  ? t('chat.toolSheet.failed', 'Failed')
                  : lifecycle === 'interrupted'
                    ? t('chat.toolSheet.stopped', 'Stopped')
                    : task?.words}
              </Text>
            </View>
          ) : null}
        </Pressable>
      </View>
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
          commandDetail={
            commandDetail ?? (quietExecution ? nativeChatFullCommand(call.input) : null)
          }
          commandLanguage={
            quietExecution
              ? nativeChatCommandLanguage(call.name, call.input)
              : (label?.commandLanguage ?? null)
          }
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
