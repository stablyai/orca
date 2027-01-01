// null while reading, [] for a complete question whose choices cannot be verified.
export function agyPlanPrompt(output: string): string[] | null {
  const question = /^Enter plan number\s*\(([^)\r\n]*)\)/im.exec(output)
  if (!question) {
    return null
  }
  const range = /^1-([1-9]\d*)(?:, or q to cancel)?$/i.exec(question[1])
  const lines = output.slice(0, question.index).trimEnd().split(/\r?\n/)
  const header = lines.findLastIndex((line) => /^Select a plan(?: for .+)?:$/i.test(line))
  const rows = lines.slice(header + 1)
  if (!range || header === -1 || rows.length !== Number(range[1])) {
    return []
  }
  const choices = rows.map((row, i) => {
    const match = /^\s*(\d+)\.\s+(.+)$/.exec(row)
    return match?.[1] === String(i + 1) ? match[2].trim() : ''
  })
  return choices.every(Boolean) ? choices : []
}
