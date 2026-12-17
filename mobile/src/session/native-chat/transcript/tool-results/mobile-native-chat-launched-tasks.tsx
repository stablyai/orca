import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { ScrollView, Text, View } from 'react-native'
import {
  isBackgroundTaskBlock,
  type NativeChatBackgroundTaskBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBackgroundTaskRun } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-background-task-run'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { toolStylesSheet, toolType } from './mobile-native-chat-tool-styles'
import { mobileBackgroundTaskSay } from '../../input/tasks/mobile-background-task-copy'

type LaunchedTasks = ReadonlyMap<string, NativeChatBackgroundTaskBlock>

const NONE: LaunchedTasks = new Map()

/** Background tasks by the step that started them, so one command reads as one row. */
const MobileNativeChatLaunchedTasksContext = createContext<LaunchedTasks>(NONE)

/** Each step's newest task, by its call id: a resumed task replaces its older record. */
export function mobileNativeChatLaunchedTasks(rows: readonly NativeChatMessage[]): LaunchedTasks {
  let tasks: Map<string, NativeChatBackgroundTaskBlock> | null = null
  for (const row of rows) {
    for (const block of row.blocks) {
      if (isBackgroundTaskBlock(block) && block.parentToolUseId) {
        tasks ??= new Map()
        tasks.set(block.parentToolUseId, block)
      }
    }
  }
  return tasks ?? NONE
}

export function MobileNativeChatLaunchedTasksProvider({
  rows,
  children
}: {
  rows: readonly NativeChatMessage[]
  children: ReactNode
}): React.JSX.Element {
  const tasks = useMemo(() => mobileNativeChatLaunchedTasks(rows), [rows])
  return (
    <MobileNativeChatLaunchedTasksContext.Provider value={tasks}>
      {children}
    </MobileNativeChatLaunchedTasksContext.Provider>
  )
}

export type MobileNativeChatLaunchedTaskValue = {
  /** "working" or "stopped · 1m 2s": the task's state in the row's value column. */
  words: string
  running: boolean
  /** Stopped before it finished: its step reads as stopped, not done. */
  stopped: boolean
  /** How it ended, its output, and where the output was saved: the task row's sheet, told here. */
  result: { sentence: string | null; output: string | null; path: string | null }
}

/** What the task a step started says in that step's row, or null when it started none. A failed task
 *  keeps its own row, with its error, so its step reads as itself. */
export function useMobileNativeChatLaunchedTask(
  callId: string | undefined,
  t: Translate
): MobileNativeChatLaunchedTaskValue | null {
  const tasks = useContext(MobileNativeChatLaunchedTasksContext)
  const task = callId ? tasks.get(callId) : undefined
  if (!task) {
    return null
  }
  const run = nativeChatBackgroundTaskRun(task, mobileBackgroundTaskSay(t))
  return run.dotState === 'failed'
    ? null
    : {
        words: run.status,
        running: run.dotState === 'working',
        stopped: run.dotState === 'idle',
        result: { sentence: run.sentence, output: run.commandOutput, path: run.output }
      }
}

/** In the step's sheet, what the task it started came to, since the step's row stands for both. */
export function MobileNativeChatLaunchedTaskResult({
  result,
  fontScale
}: {
  result: MobileNativeChatLaunchedTaskValue['result']
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(toolStylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  if (!result.sentence && !result.output && !result.path) {
    return null
  }
  const type = toolType(fontScale)
  return (
    <View style={[styles.detail, styles.detailInSheet]}>
      <Text style={[styles.sheetSection, type.meta]}>
        {t('chat.toolSheet.taskResult', 'Background task')}
      </Text>
      {result.sentence ? (
        <Text selectable style={[type.row, { color: colors.textPrimary }]}>
          {result.sentence}
        </Text>
      ) : null}
      {result.output ? (
        <ScrollView style={[styles.codeBox, styles.codeScroll]} nestedScrollEnabled>
          <Text selectable style={[styles.codeText, type.code]}>
            {result.output}
          </Text>
        </ScrollView>
      ) : null}
      {result.path ? (
        <Text selectable style={[styles.codeText, type.code, { color: colors.textMuted }]}>
          {result.path}
        </Text>
      ) : null}
    </View>
  )
}
