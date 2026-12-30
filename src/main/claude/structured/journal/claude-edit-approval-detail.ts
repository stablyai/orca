import { fileChangeApprovalDetail } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-file-change-approval-detail'
import { boundedPatch } from '../../../native-chat/agent-session-timeline/provider-timeline-bounded-patch'

const LIMITS = { inlineHeadBytes: 64 * 1024 }
// A request is presented on the main process.
const BUDGET = { fullDiffTextLimit: 0, timeoutMs: 4 }
const EDIT_FIELDS = new Set(['file_path', 'old_string', 'new_string', 'replace_all'])

// What stands around the text on its lines is not known; these stand for it.
const BEFORE = '\uE000'
const AFTER = '\uE001'

function editHunks(path: string, oldText: string, newText: string): string | null {
  const patch = boundedPatch(path, oldText, newText, BUDGET)
  const start = patch.search(/^@@ /m)
  return start === -1 ? null : patch.slice(start).replace(/\n$/, '')
}

const changedLines = (hunks: string | null): string | undefined =>
  hunks?.match(/^[+-].*$/gm)?.join('\n')

/** The same lines change whatever stands around the text. Not so where the edit joins or splits the
 *  lines at its ends: the file's own lines are then others than the text shows. */
function changesTheSameLines(
  path: string,
  oldText: string,
  newText: string,
  hunks: string
): boolean {
  const placed = editHunks(path, BEFORE + oldText + AFTER, BEFORE + newText + AFTER)
  return changedLines(placed)?.replaceAll(BEFORE, '').replaceAll(AFTER, '') === changedLines(hunks)
}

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
  const hunks = editHunks(path, oldText, newText)
  return hunks === null || !changesTheSameLines(path, oldText, newText, hunks)
    ? null
    : fileChangeApprovalDetail([{ path, label: `edit ${path}`, diff: hunks }], LIMITS)
}
