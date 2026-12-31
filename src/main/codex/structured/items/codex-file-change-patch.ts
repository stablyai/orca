import {
  splitMoveMarker,
  UNSAFE_PATCH_HEADER_PATH
} from '#shared/native-chat/tools/native-chat-edit-patch-files'
import { AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES } from '../../../native-chat/agent-session-wire/publication/history/agent-session-item-wire-form'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { replacementHunk } from '../../../native-chat/agent-session-timeline/provider-timeline-replacement-patch'

/** Building hunks splits every line on the main process, so a larger change stays raw text. */
const MAX_HUNKED_CHANGE_BYTES = 512 * 1024

type CodexFileChange = { path: string; diff: string; kind: unknown }

function isWholeFileType(type: string | null): boolean {
  return type === 'add' || type === 'delete'
}

/** Git headers bound each file; Codex's own diffs carry none, so joined files would be unattributable. */
function fileChangeSection(change: CodexFileChange): string | null {
  const kind = readRecord(change.kind)
  const type = readString(kind, 'type')
  const whole = isWholeFileType(type)
  // Only an update carries the Moved to marker; raw add/delete content may end in that text.
  const update = whole ? null : splitMoveMarker(change.diff)
  const oldPath = type === 'add' ? null : change.path
  const newPath = type === 'delete' ? null : (readString(kind, 'move_path') ?? change.path)
  if (
    UNSAFE_PATCH_HEADER_PATH.test(change.path) ||
    (newPath !== null && UNSAFE_PATCH_HEADER_PATH.test(newPath))
  ) {
    return null
  }
  // Add and delete arrive as raw file content, so they become one whole-file hunk.
  const body = update
    ? update.body.replace(/\r?(?<!\n)\n+$/, '')
    : (type === 'add'
        ? replacementHunk('', change.diff)
        : replacementHunk(change.diff, '')
      ).replace(/\r?\n$/, '')
  return [
    `diff --git a/${oldPath ?? change.path} b/${newPath ?? change.path}`,
    `--- ${oldPath === null ? '/dev/null' : `a/${oldPath}`}`,
    `+++ ${newPath === null ? '/dev/null' : `b/${newPath}`}`,
    ...(body === '' ? [] : [body])
  ].join('\n')
}

function rawChangeBytes(changes: readonly CodexFileChange[]): number {
  return changes.reduce((total, change) => total + Buffer.byteLength(change.diff), 0)
}

/** Clients get only the head of a large patch: small files first keeps the most of them whole. */
export function codexFileChangesInPatchOrder(
  changes: readonly CodexFileChange[]
): readonly CodexFileChange[] {
  return rawChangeBytes(changes) > AGENT_SESSION_WIRE_PAYLOAD_HEAD_BYTES
    ? changes.toSorted((left, right) => left.diff.length - right.diff.length)
    : changes
}

/** Single updates already carry a patch; anything else under the size cap gets git-headed hunks. */
export function codexFileChangePatch(changes: readonly CodexFileChange[]): string {
  const [only] = changes
  const onlyKind = readRecord(only?.kind)
  // Why: a move names its destination only at the end, which a clipped large patch loses.
  if (
    changes.length === 1 &&
    only &&
    !isWholeFileType(readString(onlyKind, 'type')) &&
    !readString(onlyKind, 'move_path')
  ) {
    return only.diff
  }
  const plain = (): string => changes.map((change) => change.diff).join('\n')
  if (rawChangeBytes(changes) > MAX_HUNKED_CHANGE_BYTES) {
    return plain()
  }
  const sections: string[] = []
  for (const change of changes) {
    const section = fileChangeSection(change)
    if (section === null) {
      return plain()
    }
    sections.push(section)
  }
  return sections.join('\n')
}
