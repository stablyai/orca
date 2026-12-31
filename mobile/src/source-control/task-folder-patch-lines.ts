const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/

type TaskFolderPatchLine = {
  kind: 'header' | 'added' | 'removed' | 'plain'
  text: string
  lineNumber: number
}

export function taskFolderPatchLines(patch: string): TaskFolderPatchLine[] {
  const lines = patch.trimEnd().split(/\r?\n/)
  let oldLeft = 0
  let newLeft = 0
  return lines.map((text, index) => {
    const lineNumber = index + 1
    const inHunk = oldLeft > 0 || newLeft > 0
    if (inHunk && /^(?:[-+ \\]|$)/.test(text)) {
      if (!/^[+\\]/.test(text)) {
        oldLeft -= 1
      }
      if (!/^[-\\]/.test(text)) {
        newLeft -= 1
      }
    } else {
      const hunk = HUNK_HEADER.exec(text)
      oldLeft = hunk ? Number(hunk[1] ?? 1) : 0
      newLeft = hunk ? Number(hunk[2] ?? 1) : 0
      // An untracked file's patch has no hunk, so `+++ ` is a header only right after `--- `.
      if (
        /^(?:@@|diff |index |--- )/.test(text) ||
        (text.startsWith('+++ ') && lines[index - 1]?.startsWith('--- '))
      ) {
        return { kind: 'header', text, lineNumber }
      }
    }
    const kind = text.startsWith('+') ? 'added' : text.startsWith('-') ? 'removed' : 'plain'
    return { kind, text, lineNumber }
  })
}
