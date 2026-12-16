/** Splits an ssh_config argument list the way OpenSSH argv_split does: '…' and "…" quote, \\ \" \' and unquoted "\ " escape. */
export function splitOpenSshArguments(input: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: string | null = null

  for (let index = 0; index < input.length; index++) {
    const char = input[index]
    if (char === '\\') {
      const next = input[index + 1]
      // Other backslashes, e.g. Windows path separators, stay literal.
      if (next === '"' || next === "'" || next === '\\' || (!quote && next === ' ')) {
        current += next
        index++
        continue
      }
    }

    if (quote ? char === quote : char === '"' || char === "'") {
      quote = quote ? null : char
      continue
    }

    // A # starts a comment only at a token boundary; `team#1` stays one argument.
    if (!quote && char === '#' && !current) {
      break
    }

    if (!quote && /\s/.test(char)) {
      if (current) {
        args.push(current)
        current = ''
      }
      continue
    }

    current += char
  }

  if (current) {
    args.push(current)
  }

  return args
}

export type SshConfigDirective = { key: string; rawValue: string }

/** Splits one ssh_config line into its lowercased keyword and raw value; blank and comment lines give null. */
export function parseSshConfigDirective(line: string): SshConfigDirective | null {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) {
    return null
  }

  const match = trimmed.match(/^([^=\s]+)(?:\s*=\s*|\s+)(.*)$/)
  return match ? { key: match[1].toLowerCase(), rawValue: match[2].trim() } : null
}
