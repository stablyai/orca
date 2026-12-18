// A hunk can contain literal --- and +++ lines. Only strip headers before the first hunk of each patch.
export function inlineDiffText(diff: string, filePath: string, untracked: boolean): string {
  if (untracked) {
    const prefix = `--- /dev/null\n+++ b/${filePath}\n`
    return diff.startsWith(prefix) ? diff.slice(prefix.length) : diff
  }
  let header = false
  const lines = diff.split('\n')
  return lines
    .filter((line, index) => {
      if (line.startsWith('diff --git ')) {
        header = true
        return false
      }
      if (line.startsWith('@@')) {
        header = false
      }
      if (!header) {
        return true
      }
      return !(
        /^index [0-9a-f]+\.\.[0-9a-f]+/.test(line) ||
        (line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ')) ||
        (line.startsWith('+++ ') && lines[index - 1]?.startsWith('--- '))
      )
    })
    .join('\n')
    .replace(/\n$/, '')
}
