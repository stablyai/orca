import { beginPatchFirstPath } from '../native-chat/tools/native-chat-begin-patch'
import type { ToolSnapshot } from './listener-event'
import { isPlainRecord } from '../validation/plain-record'

// Why a Map: tool names are untrusted, so 'toString' or '__proto__' must not resolve to Object.prototype members.
const TOOL_INPUT_KEYS_BY_TOOL: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries({
    Read: ['file_path', 'filePath', 'path'],
    Write: ['file_path', 'filePath', 'path'],
    Create: ['file_path', 'filePath', 'path'],
    Edit: ['file_path', 'filePath', 'path'],
    Execute: ['command'],
    MultiEdit: ['file_path', 'filePath', 'path'],
    NotebookEdit: ['notebook_path', 'file_path', 'filePath', 'path'],
    Bash: ['command'],
    // Claude Code on Windows; lookups are case-sensitive, so Copilot's powershell does not cover it.
    PowerShell: ['command'],
    Glob: ['pattern'],
    Grep: ['pattern'],
    WebFetch: ['url'],
    WebSearch: ['query'],
    // Claude Code (Agent, formerly Task) and Qwen Code (agent) name the subagent's job in a 3-5 word description.
    Agent: ['description'],
    Task: ['description'],
    agent: ['description'],
    FetchUrl: ['url'],
    // Kimi Code; lookups are case-sensitive, so FetchURL needs its own entry beside Droid's FetchUrl.
    FetchURL: ['url'],
    ReadMediaFile: ['path'],
    read_file: ['file_path', 'path', 'filePath', 'target_file', 'Path'],
    write_file: ['file_path', 'path', 'Path'],
    read_many_files: ['file_path', 'paths', 'path'],
    edit_file: ['file_path', 'path', 'Path'],
    replace: ['file_path', 'path'],
    run_shell_command: ['command'],
    run_command: ['CommandLine', 'command', 'cmd'],
    glob: ['pattern'],
    search_file_content: ['pattern'],
    web_fetch: ['url'],
    google_web_search: ['query'],
    list_directory: ['path'],
    exec_command: ['cmd', 'command'],
    shell_command: ['cmd', 'command'],
    run_terminal_cmd: ['command'],
    // Grok maps Bash/Edit/Write to these snake_case tools; retain their input previews.
    run_terminal_command: ['command'],
    search_replace: ['file_path', 'path', 'filePath'],
    write_to_file: ['TargetFile', 'path', 'file_path'],
    execute_code: ['code', 'command', 'cmd'],
    apply_patch: ['path', 'file_path'],
    view_image: ['path', 'file_path'],
    AskUser: ['question', 'prompt', 'message'],
    ask_user: ['question', 'prompt', 'message'],
    AskUserQuestion: ['questions', 'question', 'prompt', 'message'],
    ask_user_question: ['questions', 'question', 'prompt', 'message'],
    request_user_input: ['questions'],
    bash: ['command'],
    powershell: ['command'],
    create: ['path', 'file_path'],
    read: ['path', 'file_path'],
    write: ['path', 'file_path'],
    edit: ['path', 'file_path'],
    view: ['path', 'file_path'],
    grep: ['pattern'],
    rg: ['pattern'],
    str_replace_editor: ['path', 'file_path'],
    web_search: ['query'],
    fetch_content: ['url'],
    terminal: ['command'],
    patch: ['path', 'file_path'],
    search_files: ['query', 'pattern', 'path'],
    browser_navigate: ['url'],
    browser_click: ['target', 'selector', 'text'],
    browser_type: ['text', 'target', 'selector'],
    session_search: ['query'],
    skill_manage: ['action', 'name', 'file_path'],
    // Claude Code's Skill and Qwen Code's skill send `skill`; Gemini's activate_skill sends `name`.
    Skill: ['skill'],
    skill: ['skill'],
    activate_skill: ['name'],
    delegate_task: ['task', 'prompt', 'description'],
    view_file: ['AbsolutePath', 'path', 'file_path'],
    replace_file_content: ['TargetFile', 'path', 'file_path'],
    multi_replace_file_content: ['TargetFile', 'path', 'file_path'],
    list_dir: ['DirectoryPath', 'path', 'target_directory'],
    find_by_name: ['SearchDirectory', 'Pattern', 'query'],
    grep_search: ['SearchPath', 'Query', 'query', 'pattern'],
    search_web: ['query'],
    read_url_content: ['Url', 'url'],
    manage_task: ['TaskId', 'Action'],
    schedule: ['Prompt', 'DurationSeconds', 'CronExpression'],
    invoke_subagent: ['Role', 'TypeName', 'Prompt'],
    run_workflow: ['Description', 'ScriptPath'],
    ask_question: ['question', 'questions'],
    ask_permission: ['Action', 'Target', 'Reason'],
    spawn_subagent: ['prompt', 'description', 'subagent_type'],
    open_page: ['url']
  })
)

const FALLBACK_TOOL_INPUT_KEYS = [
  'command',
  'cmd',
  'code',
  'query',
  'pattern',
  'url',
  'path',
  'file_path',
  'filePath',
  'target',
  'selector',
  'text',
  'action',
  'name',
  'description',
  'CommandLine',
  'AbsolutePath',
  'TargetFile',
  'DirectoryPath',
  'SearchPath',
  'Query',
  'Url',
  'Prompt',
  'target_file',
  'target_directory',
  'Path'
] as const

/** Claude AskUserQuestion, Grok ask_user_question and Codex request_user_input send `questions: [{ question }]`, not a string. */
function readQuestionsPreview(value: unknown): string | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const questions: string[] = []
  for (const item of value) {
    const question = isPlainRecord(item) ? item.question : undefined
    if (typeof question === 'string' && question.trim().length > 0) {
      questions.push(question.trim())
    }
  }
  return questions.length > 0 ? questions.join(', ') : undefined
}

export function deriveToolInputPreview(
  toolName: string | undefined,
  toolInput: unknown
): string | undefined {
  if (typeof toolInput === 'string') {
    return toolInput
  }
  if (typeof toolInput !== 'object' || toolInput === null) {
    return undefined
  }
  if (!toolName) {
    return undefined
  }
  const keys = TOOL_INPUT_KEYS_BY_TOOL.get(toolName)
  if (!keys) {
    return undefined
  }
  const record = toolInput as Record<string, unknown>
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim().length > 0) {
      return value
    }
    const questions = key === 'questions' ? readQuestionsPreview(value) : undefined
    if (questions !== undefined) {
      return questions
    }
  }
  // Codex apply_patch hooks send the whole patch envelope as `command`.
  return toolName === 'apply_patch' && typeof record.command === 'string'
    ? (beginPatchFirstPath(record.command) ?? undefined)
    : undefined
}

export function deriveFallbackToolInputPreview(toolInput: unknown): string | undefined {
  if (typeof toolInput === 'string') {
    return toolInput
  }
  if (typeof toolInput !== 'object' || toolInput === null) {
    return undefined
  }
  const record = toolInput as Record<string, unknown>
  for (const key of FALLBACK_TOOL_INPUT_KEYS) {
    const value = record[key]
    if (typeof value === 'string' && value.trim().length > 0) {
      return value
    }
  }
  return undefined
}

export function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function hasOwnField(record: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(record, key)
}

export function hasAnyOwnField(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.some((key) => hasOwnField(record, key))
}

export function toolUpdate(
  fields: Pick<ToolSnapshot, 'toolName' | 'toolInput' | 'interactivePrompt'>,
  options?: { hasToolInputField?: boolean }
): ToolSnapshot {
  return {
    ...fields,
    hasToolUpdate: true,
    hasToolInputField: options?.hasToolInputField === true
  }
}
