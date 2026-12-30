import { fileChangeApprovalDetail } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-file-change-approval-detail'
import { boundedPatch } from '../../../native-chat/agent-session-timeline/provider-timeline-bounded-patch'

const LIMITS = { inlineHeadBytes: 64 * 1024 }
// A request is presented on the main process.
const BUDGET = { fullDiffTextLimit: 0, timeoutMs: 4 }
const EDIT_FIELDS = new Set(['file_path', 'old_string', 'new_string', 'replace_all'])

/** The one change an Edit asks for, as other agents' file approvals write theirs. Null for any input
 *  it would not show whole, or whose place in the file is not known: those keep the plain detail. */
export function claudeEditApprovalDetail(
  toolName: string,
  input: Record<string, unknown>
): string | null {
  const { file_path: path, old_string: oldText, new_string: newText } = input
  if (
    toolName !== 'Edit' ||
    Object.keys(input).some((key) => !EDIT_FIELDS.has(key)) ||
    (input.replace_all !== undefined && input.replace_all !== false) ||
    typeof path !== 'string' ||
    path === '' ||
    path.includes('\n') ||
    typeof oldText !== 'string' ||
    oldText === '' ||
    typeof newText !== 'string'
  ) {
    return null
  }
  const patch = boundedPatch(path, oldText, newText, BUDGET)
  const hunks = patch.search(/^@@ /m)
  return hunks === -1
    ? null
    : fileChangeApprovalDetail(
        [{ path, label: `edit ${path}`, diff: patch.slice(hunks).replace(/\n$/, '') }],
        LIMITS
      )
}
