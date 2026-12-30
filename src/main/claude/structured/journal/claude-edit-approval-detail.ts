import { fileChangeApprovalDetail } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-file-change-approval-detail'
import { boundedPatch } from '../../../native-chat/agent-session-timeline/provider-timeline-bounded-patch'

const LIMITS = { inlineHeadBytes: 64 * 1024 }
// A request is presented on the main process.
const BUDGET = { fullDiffTextLimit: 0, timeoutMs: 4 }
const FIELDS: Readonly<Record<string, readonly string[]>> = {
  Edit: ['file_path', 'old_string', 'new_string', 'replace_all'],
  Write: ['file_path', 'content']
}

/** The change an Edit or Write asks for, as other agents' file approvals write theirs. Null for any
 *  input it would not show whole, so nothing the person allows goes unsaid. */
export function claudeEditApprovalDetail(
  toolName: string,
  input: Record<string, unknown>
): string | null {
  const fields = Object.hasOwn(FIELDS, toolName) ? FIELDS[toolName]! : null
  const { file_path: path, old_string: oldText, replace_all: everyMatch } = input
  const newText = toolName === 'Write' ? input.content : input.new_string
  if (
    !fields ||
    Object.keys(input).some((key) => !fields.includes(key)) ||
    typeof path !== 'string' ||
    path === '' ||
    path.includes('\n') ||
    typeof newText !== 'string' ||
    (toolName === 'Edit' && typeof oldText !== 'string')
  ) {
    return null
  }
  const patch = boundedPatch(path, typeof oldText === 'string' ? oldText : null, newText, BUDGET)
  const hunks = patch.search(/^@@ /m)
  if (hunks === -1) {
    return null
  }
  const verb = toolName === 'Write' ? 'write' : 'edit'
  return fileChangeApprovalDetail(
    [
      {
        path,
        label: `${verb} ${path}${everyMatch === true ? ' (every match)' : ''}`,
        diff: patch.slice(hunks).replace(/\n$/, '')
      }
    ],
    LIMITS
  )
}
