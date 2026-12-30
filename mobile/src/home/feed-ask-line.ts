import { markdownPreviewLine } from '../components/markdown/parsing/markdown-preview-line'
import { agentToolPreviewInput } from '../../../src/shared/agent-status/presentation/agent-tool-preview'
import { parseAskFromToolInput } from '../../../src/shared/native-chat/input/native-chat-ask'
import { withoutHeredocBodyLines } from '../../../src/shared/native-chat/tools/native-chat-shell-heredocs'
import { nativeChatToolCategory } from '../../../src/shared/native-chat/tools/native-chat-tool-icon'
import { mcpToolIdentity } from '../../../src/shared/native-chat/tools/native-chat-tool-identity'
import { ellipsizeCodeUnits } from '../../../src/shared/text/surrogate-safe-text-slice'
import type { RuntimeWorktreeAgentRow } from '../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { Translate } from '../i18n/mobile-i18n'
import { isQuestionTool } from '../session/tabs/mobile-session-tab-rows'

type AskSource = Pick<
  RuntimeWorktreeAgentRow,
  'state' | 'toolName' | 'toolInput' | 'lastAssistantMessage'
>

const oneLine = (text: string | null | undefined) => text?.replace(/\s+/g, ' ').trim() ?? ''

// Shell builtins that set the stage for the command that matters ("cd app && pnpm test").
const SETUP_WORDS: ReadonlySet<string> = new Set(['cd', 'export', 'set', 'source', '.', 'unset'])
// A compact condition can include separators before its body, as in if(true && test -f file).
const SHELL_CONTROL_WORD =
  /^(?:for|foreach|try|while|until|select|do|done|if|then|elif|else|fi|case|esac|switch|catch|finally|param|function)(?:[({]|$)/i
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/

// Only top-level separators count. Inside "$(...)" an inner command has its own quotes.
function commandHeader(source: string): string {
  // A Windows path can end in a literal backslash before the closing quote.
  const windowsPath = /"[A-Za-z]:\\[^"\n]*"(?=\s|$|&&|[;|])/y
  // Skip only complete, simple case arms. A pattern can contain an unpaired ')'.
  const flatCase =
    /case\s+(?:"[\w$.-]+"|[\w$.-]+)\s+in\s+(?:\(?[\w?*.-]+\s*\)[\w$./\s-]*;;\s*)+esac(?=\s*\))/y
  // Treat the old Bash $[ ] form like $(( )) before either heredoc check sees a shift.
  const command = source.includes('<<')
    ? withoutHeredocBodyLines(
        source.replace(/\$\[(?:[-\w$ \t+*/%<>=!&|^~?:()]|\[[^[\]\n]*\])+\]/g, '$((0))')
      )
    : source
  const mayContainCase = command.includes('esac') || command.endsWith('…')
  const closers: string[] = []
  let header = ''
  let start = 0
  let wordBoundary = true
  for (let i = 0; i < command.length; i++) {
    const at = i
    const char = command[i]
    const close = closers.at(-1)
    const boundary: boolean = wordBoundary
    wordBoundary = /[\s;&|(]/.test(char)
    if (char === close) {
      closers.pop()
    } else if (close !== "'" && char === '\\') {
      i++
      wordBoundary = command[i] === '\n' && boundary
    } else if (close === '"' && char === '$' && command[i + 1] === '(') {
      closers.push(')')
      wordBoundary = true
      i++
    } else if (close === '"' || close === "'") {
      continue
    } else if (char === '#' && boundary) {
      const newline = command.indexOf('\n', i)
      i = newline === -1 ? command.length : newline - 1
    } else if (
      close === ')' &&
      mayContainCase &&
      char === 'c' &&
      /[\s;&|(]case\s/.test(command.slice(i - 1, i + 5))
    ) {
      flatCase.lastIndex = i
      if (!flatCase.test(command)) {
        return header
      }
      i = flatCase.lastIndex - 1
    } else if (char === '"' || char === "'") {
      windowsPath.lastIndex = i
      if (char === '"' && windowsPath.test(command)) {
        i = windowsPath.lastIndex - 1
      } else {
        closers.push(char)
      }
    } else if (char === '(' && (close === ')' || command[i + 1] === '(')) {
      closers.push(')')
    } else {
      continue
    }
    if (!close) {
      header += command.slice(start, at)
      if (char !== '#' && !(char === '\\' && command[i] === '\n')) {
        // "\." is the "." builtin with aliases bypassed, as in nvm's setup snippet.
        header += char === '(' ? '(())' : boundary && command.startsWith('\\.', at) ? '.' : '""'
      }
    }
    if (!closers.length) {
      start = i + 1
    }
  }
  return closers.length ? header : header + command.slice(start)
}

/** The program a command runs ("pnpm" for `cd app && FOO=1 pnpm test`), or null when none stands out. */
export function commandProgram(command: string): string | null {
  // A Feed row only needs a prefix. An ellipsis keeps a clipped word from looking like a program.
  const unquoted = commandHeader(ellipsizeCodeUnits(command, 4096))
  // Stop at a heredoc line even for delimiters the shared scanner skips, like <<!.
  const heredoc = unquoted.search(/(?:^|[^<])<<(?!<)/)
  const body = heredoc === -1 ? -1 : unquoted.indexOf('\n', heredoc + 2)
  const header = body === -1 ? unquoted : unquoted.slice(0, body)
  for (const part of header.split(/&&|[;|\n]/)) {
    const words = part
      .trim()
      .split(/\s+/)
      .filter((word) => word && !ENV_ASSIGNMENT.test(word))
    const wrapped = words[0] === 'sudo' || words[0] === 'env'
    const head = wrapped ? words[1] : words[0]
    // A wrapper's options can take values ("sudo -u root pnpm"), so what follows them is a guess.
    if (wrapped && head?.startsWith('-')) {
      return null
    }
    if (!head || SETUP_WORDS.has(head)) {
      continue
    }
    if (!wrapped && SHELL_CONTROL_WORD.test(head)) {
      return null
    }
    const program = head.split('/').pop() ?? ''
    if (/^[\w.+-]+$/.test(program)) {
      return program
    }
    // A variable, call operator or quoted path hid the program; a later part would name the wrong one.
    // PowerShell's "$env:NAME=" only sets the stage, and after "NAME=$(cat" head is just an argument.
    const leads = wrapped || part.trimStart().startsWith(head)
    if (leads && /^(?!\$env:)(?:[&$]|.*"")/i.test(head)) {
      return null
    }
  }
  return null
}

const fileName = (path: string) =>
  oneLine(path)
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() ?? ''

/** The question itself, from a question tool's input: its JSON, or the plain text a host previews. */
function askedQuestion(agent: AskSource): string {
  const input = agent.toolInput?.trim() ?? ''
  const question = parseAskFromToolInput(agent.toolName ?? undefined, input)?.questions[0]?.question
  // JSON a host cut short parses as nothing, and isn't words.
  return markdownPreviewLine(question ?? (/^(\{|\[\s*[{"])/.test(input) ? '' : input))
}

/**
 * What a waiting agent wants, in a few plain words for Feed, never the raw command or patch: the
 * question it asks, "Wants to run pnpm", "Wants to edit auth.ts", or the first line of what it said.
 * Always something: a host can say only that a chat waits, and a list without it would read as "nothing
 * needs you". A turn that merely ended is done, never waiting, so it isn't asked about here.
 */
export function feedAskLine(agent: AskSource, t: Translate): string {
  const toolName = agent.toolName?.trim() || undefined
  const said = markdownPreviewLine(
    agent.lastAssistantMessage?.split('\n').find((line) => line.trim()) ?? ''
  )
  const waitsForAnswer = t('chat.askRow.waitingForYou', 'Waiting for your answer')
  if (isQuestionTool(toolName)) {
    return askedQuestion(agent) || said || waitsForAnswer
  }
  if (!toolName) {
    return (
      said ||
      (agent.state === 'blocked'
        ? t('bots.row.permissionNeeded', 'Permission needed')
        : waitsForAnswer)
    )
  }
  if (toolName === 'ExitPlanMode') {
    return t('home.feed.ask.plan', 'Plan ready for your review')
  }
  const target = agentToolPreviewInput(agent, false)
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
