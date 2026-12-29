import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { ScrollView, Text, View } from 'react-native'
import {
  isBackgroundTaskBlock,
  type NativeChatBackgroundTaskBlock,
  type NativeChatBlock,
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
type LaunchedTaskEntry = { callId: string; block: NativeChatBackgroundTaskBlock }
type Fields = Readonly<Record<string, unknown>>

type LaunchedTasksStore = {
  isLatest: (callId: string, block: NativeChatBackgroundTaskBlock) => boolean
  get: (callId: string) => NativeChatBackgroundTaskBlock | undefined
  subscribe: (callId: string, listener: () => void) => () => void
  prepare: (rows: readonly NativeChatMessage[]) => void
  commit: () => void
}

const NONE: LaunchedTasks = new Map()
const NOOP_UNSUBSCRIBE = () => {}
const NO_LAUNCHED_TASK_ENTRIES: readonly LaunchedTaskEntry[] = []
const launchedTaskEntriesByBlocks = new WeakMap<
  readonly NativeChatBlock[],
  readonly LaunchedTaskEntry[]
>()

function rowLaunchedTaskEntries(blocks: readonly NativeChatBlock[]): readonly LaunchedTaskEntry[] {
  const cached = launchedTaskEntriesByBlocks.get(blocks)
  if (cached !== undefined) {
    return cached
  }
  let found: LaunchedTaskEntry[] | null = null
  for (const block of blocks) {
    if (isBackgroundTaskBlock(block) && block.parentToolUseId) {
      found ??= []
      found.push({ callId: block.parentToolUseId, block })
    }
  }
  const result = found ?? NO_LAUNCHED_TASK_ENTRIES
  launchedTaskEntriesByBlocks.set(blocks, result)
  return result
}

function sameFields(a: Fields, b: Fields): boolean {
  if (a === b) {
    return true
  }
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && Object.is(a[key], b[key]))
  )
}

/** Background tasks by the step that started them, subscribed per callId so streaming skips untouched tool rows. */
const MobileNativeChatLaunchedTasksContext = createContext<LaunchedTasksStore | null>(null)

/** Each step's newest task, by its call id: a resumed task replaces its older record. */
export function mobileNativeChatLaunchedTasks(rows: readonly NativeChatMessage[]): LaunchedTasks {
  let tasks: Map<string, NativeChatBackgroundTaskBlock> | null = null
  for (const row of rows) {
    for (const entry of rowLaunchedTaskEntries(row.blocks)) {
      tasks ??= new Map()
      tasks.set(entry.callId, entry.block)
    }
  }
  return tasks ?? NONE
}

function stabilizeLaunchedTasks(prev: LaunchedTasks, next: LaunchedTasks): LaunchedTasks {
  if (prev === next) {
    return prev
  }
  let changed = prev.size !== next.size
  let merged: Map<string, NativeChatBackgroundTaskBlock> | null = null
  for (const [callId, nextBlock] of next) {
    const prevBlock = prev.get(callId)
    merged ??= new Map()
    if (prevBlock !== undefined && sameFields(prevBlock, nextBlock)) {
      // Preserve previous block identity when a reload produces an identical record.
      merged.set(callId, prevBlock)
    } else {
      merged.set(callId, nextBlock)
      changed = true
    }
  }
  return changed ? (merged ?? NONE) : prev
}

function createLaunchedTasksStore(initialRows: readonly NativeChatMessage[]): LaunchedTasksStore {
  let preparedRows = initialRows
  let latest = mobileNativeChatLaunchedTasks(initialRows)
  let preparedTasks = latest
  let committedTasks = preparedTasks
  const listeners = new Map<string, Set<() => void>>()

  const notify = (callId: string) => {
    const set = listeners.get(callId)
    if (!set) {
      return
    }
    for (const listener of Array.from(set)) {
      listener()
    }
  }

  return {
    // The transcript needs the exact row, even when a reload reuses an equivalent step value.
    isLatest: (callId, block) => latest.get(callId) === block,
    get: (callId) => preparedTasks.get(callId),
    subscribe: (callId, listener) => {
      let set = listeners.get(callId)
      if (!set) {
        set = new Set()
        listeners.set(callId, set)
      }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0) {
          listeners.delete(callId)
        }
      }
    },
    prepare: (rows) => {
      if (rows === preparedRows) {
        return
      }
      preparedRows = rows
      latest = mobileNativeChatLaunchedTasks(rows)
      preparedTasks = stabilizeLaunchedTasks(preparedTasks, latest)
    },
    commit: () => {
      if (committedTasks === preparedTasks) {
        return
      }
      const prev = committedTasks
      const next = preparedTasks
      committedTasks = next
      const changed: string[] = []
      for (const [callId, nextBlock] of next) {
        if (prev.get(callId) !== nextBlock) {
          changed.push(callId)
        }
      }
      for (const callId of prev.keys()) {
        if (!next.has(callId)) {
          changed.push(callId)
        }
      }
      for (const callId of changed) {
        notify(callId)
      }
    }
  }
}

export function MobileNativeChatLaunchedTasksProvider({
  rows,
  children
}: {
  rows: readonly NativeChatMessage[]
  children: ReactNode
}): React.JSX.Element {
  const [store] = useState(() => createLaunchedTasksStore(rows))
  // Stage snapshot before children render so newly mounted tool lines see their task on frame one.
  store.prepare(rows)
  useLayoutEffect(() => {
    store.commit()
  }, [store, rows])
  return (
    <MobileNativeChatLaunchedTasksContext.Provider value={store}>
      {children}
    </MobileNativeChatLaunchedTasksContext.Provider>
  )
}

export function useMobileNativeChatLatestTask(): LaunchedTasksStore['isLatest'] | undefined {
  return useContext(MobileNativeChatLaunchedTasksContext)?.isLatest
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
  const store = useContext(MobileNativeChatLaunchedTasksContext)
  const subscribe = useCallback(
    (listener: () => void) =>
      store && callId ? store.subscribe(callId, listener) : NOOP_UNSUBSCRIBE,
    [store, callId]
  )
  const getSnapshot = useCallback(
    () => (store && callId ? store.get(callId) : undefined),
    [store, callId]
  )
  const task = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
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
