/** Gives the copy its own id and points saved tool output at the copy's folder. */
export function rewriteCopiedTranscript(
  content: string,
  input: { fromId: string; toId: string; sessionDirectory: string | null }
): string {
  const renamed = content.replaceAll(input.fromId, input.toId)
  if (input.sessionDirectory === null) {
    return renamed
  }
  // A Windows drive needs its two JSON backslashes, or `to:\n/home` reads as a drive.
  // ponytail: a source path containing spaces keeps its prefix; pass the source folder if that bites.
  const sourceDirectory = new RegExp(
    `(?:(?<![A-Za-z])[A-Za-z]:\\\\{2}|/)(?:[^\\\\/"'\\s<>]+[\\\\/]+)*?projects[\\\\/]+[A-Za-z0-9-]+[\\\\/]+${input.toId}(?=[\\\\/])`,
    'g'
  )
  const escaped = JSON.stringify(input.sessionDirectory).slice(1, -1)
  return renamed.replace(sourceDirectory, () => escaped)
}
