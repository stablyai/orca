import { markdownPreviewLine } from '../components/markdown/parsing/markdown-preview-line'
import { agentToolPreviewInput } from '../../../src/shared/agent-status/presentation/agent-tool-preview'
import { nativeChatToolCategory } from '../../../src/shared/native-chat/tools/native-chat-tool-icon'
import { mcpToolIdentity } from '../../../src/shared/native-chat/tools/native-chat-tool-identity'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { Translate } from '../i18n/mobile-i18n'
import { isQuestionTool } from '../session/tabs/mobile-session-tab-rows'

type AskSource = Pick<RuntimeWorktreeAgentRow, 'toolName' | 'toolInput' | 'lastAssistantMessage'>

const oneLine = (text: string | null | undefined) => text?.replace(/\s+/g, ' ').trim() ?? ''

// Shell builtins that set the stage for the command that matters ("cd app && pnpm test").
const SETUP_WORDS: ReadonlySet<string> = new Set(['cd', 'export', 'set', 'source', '.', 'unset'])
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** The program a command runs ("pnpm" for `cd app && FOO=1 pnpm test`), or null when none stands out. */
export function commandProgram(command: string): string | null {
  for (const part of command.split(/&&|\|\||;|\|/)) {
    const words = part
      .trim()
      .split(/\s+/)
      .filter((word) => word && !ENV_ASSIGNMENT.test(word))
    const head = words[0] === 'sudo' || words[0] === 'env' ? words[1] : words[0]
    if (!head || SETUP_WORDS.has(head)) {
      continue
    }
    const program = head.split('/').pop() ?? ''
    if (/^[\w.+-]+$/.test(program)) {
      return program
    }
  }
  return null
}

const fileName = (path: string) =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() ?? ''

/**
 * What a waiting agent wants, in a few plain words for Feed, never the raw command or patch: "Wants to
 * run pnpm", "Wants to edit auth.ts", the question it asks, or the first line of what it said. Null when
 * it has nothing to say.
 */
export function feedAskLine(agent: AskSource, t: Translate): string | null {
  const toolName = agent.toolName?.trim() || undefined
  const said = markdownPreviewLine(
    agent.lastAssistantMessage?.split('\n').find((line) => line.trim()) ?? ''
  )
  if (isQuestionTool(toolName)) {
    return said || t('home.feed.ask.question', 'Has a question for you')
  }
  // No tool and nothing said: its turn just ended, which is your turn, not an ask.
  if (!toolName) {
    return said || null
  }
  if (toolName === 'ExitPlanMode') {
    return t('home.feed.ask.plan', 'Plan ready for your review')
  }
  const target = oneLine(agentToolPreviewInput(agent, false))
  switch (nativeChatToolCategory(toolName, undefined, agent.toolInput)) {
    case 'unknown': {
      const program = commandProgram(target)
      return program
        ? t('home.feed.ask.runProgram', 'Wants to run {{program}}', { program })
        : t('home.feed.ask.runCommand', 'Wants to run a command')
    }
    case 'browser':
      return t('home.feed.ask.browser', 'Wants to use the browser')
    case 'fileChange': {
      const file = fileName(target)
      return file
        ? t('home.feed.ask.editFile', 'Wants to edit {{file}}', { file })
        : t('home.feed.ask.editFiles', 'Wants to edit files')
    }
    case 'read': {
      const file = fileName(target)
      return file
        ? t('home.feed.ask.readFile', 'Wants to read {{file}}', { file })
        : t('home.feed.ask.lookThrough', 'Wants to look through files')
    }
    case 'search':
    case 'listFiles':
      return t('home.feed.ask.lookThrough', 'Wants to look through files')
    case 'webSearch': {
      const site = /^https?:\/\/([^/\s]+)/i.exec(target)?.[1]?.replace(/^www\./, '')
      return site
        ? t('home.feed.ask.openSite', 'Wants to open {{site}}', { site })
        : t('home.feed.ask.webSearch', 'Wants to search the web')
    }
    case 'mcpToolCall':
      return t('home.feed.ask.useTool', 'Wants to use {{tool}}', {
        tool: mcpToolIdentity(toolName)?.server ?? toolName
      })
    case 'subAgentActivity':
    case 'todoList':
    case 'other':
    case null:
      return t('home.feed.ask.useTool', 'Wants to use {{tool}}', { tool: toolName })
  }
}
