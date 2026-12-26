export function inlineCommentLineNumber(input: string): number | null {
  const value = input.trim()
  const line = Number(value)
  return /^\d+$/.test(value) && Number.isSafeInteger(line) && line > 0 ? line : null
}
