import { getIntlLocale, translate } from '@/i18n/i18n'
import {
  continueNativeChatToolRunClause,
  nativeChatToolRunSentence as sharedRunSentence,
  type NativeChatToolRunSentenceWords
} from '../../../../../../shared/native-chat/tools/native-chat-tool-run-sentence'
import type { NativeChatToolCategory } from '../../../../../../shared/native-chat/tools/native-chat-tool-icon'
import type {
  NativeChatBlock,
  NativeChatToolCallBlock
} from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatToolLineLabel } from '#shared/native-chat/tools/native-chat-tool-line-label'
import { nativeChatCommandRow } from '#shared/native-chat/tools/native-chat-command-row'
import { describeLatestToolCall } from '#shared/native-chat/tools/native-chat-tool-activity'
import type { NativeChatToolRunHeader } from '#shared/native-chat/tools/native-chat-tool-run-header'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { Translate } from '@/i18n/use-translate'
import { nativeChatToolRowVerb } from '../lines/native-chat-tool-line-label'

/** More than the widest header shows; its end is cut there. */
const MAX_LIVE_COMMAND_LENGTH = 400

/** What a run's header says of its calls. Between its calls a live run reads as finished. */
export function nativeChatRunCallWords(
  header: Pick<NativeChatToolRunHeader, 'callCount' | 'latestCallLabel' | 'latestCallCommand'>,
  loneCommand: { text: string } | null,
  running: NativeChatToolCallBlock | undefined,
  t: Translate
): {
  /** A lone call names itself instead of its count: "Running" and its command, "Reading" and its file. */
  ownWords: string | null
  /** The newest call, beside the count. */
  callLabel: string | null
  callCommand: string | null
  /** Whether the running call's clock stands here. */
  clock: boolean
} {
  const line = running && nativeChatToolLineLabel({ ...running, state: 'running' })
  // A subagent has a row of its own below, so the header only counts it.
  if (!line || line.verb === 'subagent') {
    const ownWords = (!running && loneCommand?.text) || null
    return {
      ownWords,
      callLabel: ownWords === null ? header.latestCallLabel : null,
      callCommand: header.latestCallCommand,
      clock: false
    }
  }
  const { verb, target, fullCommand } = line
  // What the agent said a command is for names it running and finished alike.
  const said = fullCommand ? nativeChatCommandRow(running.name, running.input) : null
  const described = said?.described ? said.text : null
  const command =
    fullCommand && sliceAtCodeUnitLimit(fullCommand, MAX_LIVE_COMMAND_LENGTH).replace(/\s+/g, ' ')
  const words = described ?? (command || target)
  const ownWords =
    header.callCount === 1 && verb && words
      ? (described ?? `${nativeChatToolRowVerb(verb, t)} ${words}`)
      : null
  return {
    ownWords,
    callLabel:
      ownWords === null ? described || command || describeLatestToolCall(running).label : null,
    callCommand: fullCommand,
    clock: true
  }
}

/** Extraction requires literal keys/fallbacks; parity tests keep these clauses aligned with mobile’s shared record. */
function clause(category: NativeChatToolCategory, count: number, live: boolean): string {
  const one = count === 1
  if (live) {
    return liveClause(category, count)
  }
  switch (category) {
    case 'read':
      return translate('components.native-chat.tool.runRead', 'Read {{count}} files', {
        count,
        defaultValue_one: 'Read {{count}} file'
      })
    case 'search':
      return translate('components.native-chat.tool.runSearch', 'Searched {{count}} times', {
        count,
        defaultValue_one: 'Searched {{count}} time'
      })
    case 'listFiles':
      return translate('components.native-chat.tool.runListFiles', 'Listed {{count}} directories', {
        count,
        defaultValue_one: 'Listed {{count}} directory'
      })
    case 'unknown':
      return translate('components.native-chat.tool.runCommand', 'Ran {{count}} commands', {
        count,
        defaultValue_one: 'Ran {{count}} command'
      })
    case 'fileChange':
      return translate('components.native-chat.tool.runFileChange', 'Edited {{count}} files', {
        count,
        defaultValue_one: 'Edited {{count}} file'
      })
    case 'webSearch':
      return translate(
        'components.native-chat.tool.runWebSearch',
        'Searched the web {{count}} times',
        { count, defaultValue_one: 'Searched the web {{count}} time' }
      )
    case 'browser':
      return one
        ? translate('components.native-chat.tool.runBrowserOne', 'Used the browser')
        : translate('components.native-chat.tool.runBrowser', 'Used the browser {{count}} times', {
            count,
            defaultValue_one: 'Used the browser {{count}} time'
          })
    case 'mcpToolCall':
      return translate(
        'components.native-chat.tool.runIntegration',
        'Used {{count}} integrations',
        { count, defaultValue_one: 'Used {{count}} integration' }
      )
    case 'subAgentActivity':
      return translate('components.native-chat.tool.runAgent', 'Ran {{count}} agents', {
        count,
        defaultValue_one: 'Ran {{count}} agent'
      })
    case 'todoList':
      return one
        ? translate('components.native-chat.tool.runPlanOne', 'Updated the plan')
        : translate('components.native-chat.tool.runPlan', 'Updated the plan {{count}} times', {
            count,
            defaultValue_one: 'Updated the plan {{count}} time'
          })
    case 'other':
      return translate('components.native-chat.tool.runTool', 'Used {{count}} tools', {
        count,
        defaultValue_one: 'Used {{count}} tool'
      })
  }
}

function liveClause(category: NativeChatToolCategory, count: number): string {
  const one = count === 1
  switch (category) {
    case 'read':
      return translate('components.native-chat.tool.runLiveRead', 'Reading {{count}} files', {
        count,
        defaultValue_one: 'Reading {{count}} file'
      })
    case 'search':
      return translate('components.native-chat.tool.runLiveSearch', 'Searching {{count}} times', {
        count,
        defaultValue_one: 'Searching {{count}} time'
      })
    case 'listFiles':
      return translate(
        'components.native-chat.tool.runLiveListFiles',
        'Listing {{count}} directories',
        { count, defaultValue_one: 'Listing {{count}} directory' }
      )
    case 'unknown':
      return translate('components.native-chat.tool.runLiveCommand', 'Running {{count}} commands', {
        count,
        defaultValue_one: 'Running {{count}} command'
      })
    case 'fileChange':
      return translate('components.native-chat.tool.runLiveFileChange', 'Editing {{count}} files', {
        count,
        defaultValue_one: 'Editing {{count}} file'
      })
    case 'webSearch':
      return translate(
        'components.native-chat.tool.runLiveWebSearch',
        'Searching the web {{count}} times',
        { count, defaultValue_one: 'Searching the web {{count}} time' }
      )
    case 'browser':
      return one
        ? translate('components.native-chat.tool.runLiveBrowserOne', 'Using the browser')
        : translate(
            'components.native-chat.tool.runLiveBrowser',
            'Using the browser {{count}} times',
            { count, defaultValue_one: 'Using the browser {{count}} time' }
          )
    case 'mcpToolCall':
      return translate(
        'components.native-chat.tool.runLiveIntegration',
        'Using {{count}} integrations',
        { count, defaultValue_one: 'Using {{count}} integration' }
      )
    case 'subAgentActivity':
      return translate('components.native-chat.tool.runLiveAgent', 'Running {{count}} agents', {
        count,
        defaultValue_one: 'Running {{count}} agent'
      })
    case 'todoList':
      return one
        ? translate('components.native-chat.tool.runLivePlanOne', 'Updating the plan')
        : translate(
            'components.native-chat.tool.runLivePlan',
            'Updating the plan {{count}} times',
            { count, defaultValue_one: 'Updating the plan {{count}} time' }
          )
    case 'other':
      return translate('components.native-chat.tool.runLiveTool', 'Using {{count}} tools', {
        count,
        defaultValue_one: 'Using {{count}} tool'
      })
  }
}

const LOCALIZED_WORDS: NativeChatToolRunSentenceWords = {
  continuation: (text) => continueNativeChatToolRunClause(text, getIntlLocale()),
  clause,
  pair: (first, second) =>
    translate('components.native-chat.tool.runPair', '{{value0}} and {{value1}}', {
      value0: first,
      value1: second
    }),
  list: (leading, last) =>
    translate('components.native-chat.tool.runList', '{{value0}}, and {{value1}}', {
      value0: leading.join(translate('components.native-chat.tool.runListSeparator', ', ')),
      value1: last
    })
}

export function nativeChatToolRunSentence(
  blocks: readonly NativeChatBlock[],
  { live = false }: { live?: boolean } = {}
): string | null {
  return sharedRunSentence(blocks, { live }, LOCALIZED_WORDS)
}
