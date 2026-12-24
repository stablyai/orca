export type HookShellKind = 'posix' | 'windows' | 'powershell'

export type ShellToken = {
  start: number
  end: number
  value: string
  quote: 'none' | 'single' | 'double'
  innerStart?: number
  innerEnd?: number
  isOperator: boolean
  resetsCommand: boolean
  isPowerShellCallOp?: boolean
}

function isTokenBoundaryChar(ch: string): boolean {
  return (
    ch === ' ' ||
    ch === '\t' ||
    ch === '\f' ||
    ch === '\v' ||
    ch === '\n' ||
    ch === '\r' ||
    ch === '&' ||
    ch === '|' ||
    ch === ';' ||
    ch === '(' ||
    ch === ')' ||
    ch === '{' ||
    ch === '}' ||
    ch === '<' ||
    ch === '>'
  )
}

function readOperatorToken(
  command: string,
  index: number,
  shellKind: HookShellKind
): { token: ShellToken; nextIndex: number } | null {
  const ch = command[index]!
  const next = command[index + 1]
  if (ch === '\r' || ch === '\n') {
    const end = ch === '\r' && next === '\n' ? index + 2 : index + 1
    return {
      token: {
        start: index,
        end,
        value: command.slice(index, end),
        quote: 'none',
        isOperator: true,
        resetsCommand: true
      },
      nextIndex: end
    }
  }
  if (ch === ';' || ch === '(' || ch === ')' || ch === '{' || ch === '}') {
    return {
      token: {
        start: index,
        end: index + 1,
        value: ch,
        quote: 'none',
        isOperator: true,
        resetsCommand: true
      },
      nextIndex: index + 1
    }
  }
  if (ch === '&' || ch === '|') {
    const doubled = next === ch
    const end = doubled ? index + 2 : index + 1
    return {
      token: {
        start: index,
        end,
        value: command.slice(index, end),
        quote: 'none',
        isOperator: true,
        resetsCommand: true,
        isPowerShellCallOp: shellKind === 'powershell' && ch === '&' && !doubled
      },
      nextIndex: end
    }
  }
  if (ch === '>' || ch === '<') {
    const twoChar = next === ch || next === '&'
    const end = twoChar ? index + 2 : index + 1
    return {
      token: {
        start: index,
        end,
        value: command.slice(index, end),
        quote: 'none',
        isOperator: true,
        resetsCommand: false
      },
      nextIndex: end
    }
  }
  return null
}

function isPosixDoubleQuoteEscape(ch: string): boolean {
  return ch === '"' || ch === '\\' || ch === '$' || ch === '`' || ch === '\n'
}

export function decodePosixDoubleQuoted(rawInner: string): {
  value: string
  charStarts: number[]
  charEnds: number[]
} {
  let value = ''
  const charStarts: number[] = []
  const charEnds: number[] = []
  let index = 0
  while (index < rawInner.length) {
    const ch = rawInner[index]!
    if (ch === '\\' && index + 1 < rawInner.length) {
      const next = rawInner[index + 1]!
      if (next === '\n') {
        index += 2
        continue
      }
      if (isPosixDoubleQuoteEscape(next)) {
        value += next
        charStarts.push(index)
        charEnds.push(index + 2)
        index += 2
        continue
      }
    }
    value += ch
    charStarts.push(index)
    charEnds.push(index + 1)
    index += 1
  }
  return { value, charStarts, charEnds }
}

function readQuotedSegment(
  command: string,
  startIndex: number,
  delim: "'" | '"',
  shellKind: HookShellKind
): { text: string; innerStart: number; innerEnd: number; nextIndex: number } {
  const innerStart = startIndex + 1
  let index = innerStart
  let text = ''
  while (index < command.length) {
    const inner = command[index]!
    if (
      delim === "'" &&
      shellKind === 'powershell' &&
      inner === "'" &&
      command[index + 1] === "'"
    ) {
      text += "'"
      index += 2
      continue
    }
    if (delim === '"' && shellKind === 'posix' && inner === '\\' && index + 1 < command.length) {
      const next = command[index + 1]!
      if (next === '\n') {
        index += 2
        continue
      }
      if (isPosixDoubleQuoteEscape(next)) {
        text += next
        index += 2
        continue
      }
    }
    if (
      delim === '"' &&
      shellKind === 'powershell' &&
      inner === '`' &&
      index + 1 < command.length &&
      (command[index + 1] === '"' || command[index + 1] === '`')
    ) {
      text += command[index + 1]!
      index += 2
      continue
    }
    if (delim === '"' && shellKind !== 'posix' && inner === '"' && command[index + 1] === '"') {
      text += '"'
      index += 2
      continue
    }
    if (inner === delim) {
      return { text, innerStart, innerEnd: index, nextIndex: index + 1 }
    }
    text += inner
    index += 1
  }
  return { text, innerStart, innerEnd: index, nextIndex: index }
}

export function tokenizeShellCommand(command: string, shellKind: HookShellKind): ShellToken[] {
  const tokens: ShellToken[] = []
  let index = 0
  const allowBackslashEscape = shellKind === 'posix'

  while (index < command.length) {
    while (index < command.length && /[ \t\f\v]/.test(command[index]!)) {
      index += 1
    }
    if (index >= command.length) {
      break
    }
    const operator = readOperatorToken(command, index, shellKind)
    if (operator) {
      tokens.push(operator.token)
      index = operator.nextIndex
      continue
    }

    const start = index
    let value = ''
    let quote: ShellToken['quote'] = 'none'
    let innerStart: number | undefined
    let innerEnd: number | undefined
    let sawMixed = false
    let sawQuoted = false

    while (index < command.length) {
      const current = command[index]!
      if (isTokenBoundaryChar(current)) {
        break
      }
      const isQuoteDelim = current === '"' || (current === "'" && shellKind !== 'windows')
      if (isQuoteDelim) {
        if (quote === 'none' && value.length === 0) {
          quote = current === "'" ? 'single' : 'double'
        } else {
          sawMixed = true
        }
        sawQuoted = true
        const segment = readQuotedSegment(command, index, current, shellKind)
        value += segment.text
        innerStart = segment.innerStart
        innerEnd = segment.innerEnd
        index = segment.nextIndex
        continue
      }
      if (sawQuoted) {
        sawMixed = true
      }
      if (allowBackslashEscape && current === '\\' && index + 1 < command.length) {
        value += command[index + 1]!
        index += 2
        continue
      }
      value += current
      index += 1
    }

    const pureQuote = sawMixed ? 'none' : quote
    tokens.push({
      start,
      end: index,
      value,
      quote: pureQuote,
      ...(pureQuote === 'double' && innerStart !== undefined && innerEnd !== undefined
        ? { innerStart, innerEnd }
        : {}),
      isOperator: false,
      resetsCommand: false
    })
  }
  return tokens
}
