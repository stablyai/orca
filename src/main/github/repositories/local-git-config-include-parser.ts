import { isAbsolute, join, resolve } from 'node:path'
import { ownRetainedString } from '../../../shared/text/own-retained-string'
import { gitHomeDirectories } from '../../git/source-control/input-stamps/stamped-git-config-parser'

function resolveGitHomeConfigPath(includePath: string, baseDir: string): string {
  const { home } = gitHomeDirectories()
  if (includePath === '~') {
    return home
  }
  if (includePath.startsWith('~/')) {
    return join(home, includePath.slice(2))
  }
  if (includePath.startsWith('~')) {
    // Named-user expansion (~user/path) depends on OS user DB; decline signing instead of watching a wrong literal path.
    throw new Error('Unsupported named-user tilde expansion in Git config include path')
  }
  if (isAbsolute(includePath)) {
    return includePath
  }
  return resolve(baseDir, includePath)
}

/** Join Git config backslash-newline continuations (`\\\n` / `\\\r\n`) outside comments before parsing. */
function joinGitConfigContinuedLines(configText: string): string {
  if (!configText.includes('\\\n') && !configText.includes('\\\r\n')) {
    return configText
  }
  let out = ''
  let inQuotes = false
  let inComment = false
  for (let index = 0; index < configText.length; index += 1) {
    const char = configText[index]
    if (char === '\n') {
      inComment = false
      inQuotes = false
      out += char
      continue
    }
    if (inComment) {
      out += char
      continue
    }
    if (char === '\\') {
      const next = configText[index + 1]
      if (next === '\n') {
        index += 1
        continue
      }
      if (next === '\r' && configText[index + 2] === '\n') {
        index += 2
        continue
      }
      if (next !== undefined) {
        out += char + next
        index += 1
        continue
      }
    }
    if (char === '"') {
      inQuotes = !inQuotes
    } else if (!inQuotes && (char === '#' || char === ';')) {
      inComment = true
    }
    out += char
  }
  return out
}

export function parseIncludedConfigPaths(
  configText: string,
  baseDir: string
): { paths: string[]; onBranch: boolean } {
  const logicalText = joinGitConfigContinuedLines(configText)
  const includedPaths: string[] = []
  let inIncludeSection = false
  let onBranch = false
  let cursor = 0
  while (cursor <= logicalText.length) {
    const newlineIndex = logicalText.indexOf('\n', cursor)
    const end = newlineIndex === -1 ? logicalText.length : newlineIndex
    const lineEnd = end > cursor && logicalText.charCodeAt(end - 1) === 13 ? end - 1 : end
    let line = logicalText.slice(cursor, lineEnd).trim()
    if (line && !line.startsWith('#') && !line.startsWith(';')) {
      if (line.charCodeAt(0) === 91) {
        const section = parseConfigSection(line)
        if (section) {
          inIncludeSection = section.name === 'include' || /^includeif\s/.test(section.name)
          onBranch ||= /^includeif\s+"onbranch:/.test(section.name)
          line = section.rest
        }
      }
      if (inIncludeSection) {
        const includePath = parseIncludedConfigPath(line)
        if (includePath) {
          // Detach resolved path so cached entries never pin a multi-hundred-KB .git/config string.
          includedPaths.push(ownRetainedString(resolveGitHomeConfigPath(includePath, baseDir)))
        }
      }
    }
    if (newlineIndex === -1) {
      break
    }
    cursor = newlineIndex + 1
  }
  return { paths: includedPaths, onBranch }
}

function parseConfigSection(line: string): { name: string; rest: string } | null {
  if (!line.startsWith('[')) {
    return null
  }
  let quote: string | null = null
  for (let index = 1; index < line.length; index += 1) {
    const char = line[index]
    if (quote) {
      if (char === '\\') {
        index += 1
        continue
      }
      if (char === quote) {
        quote = null
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char !== ']') {
      continue
    }
    return {
      name: line.slice(1, index).replace(/\\(.)/g, '$1').trim().toLowerCase(),
      rest: line.slice(index + 1).trim()
    }
  }
  return null
}

function parseIncludedConfigPath(line: string): string | null {
  const match = line.match(/^path\s*=\s*(.+)$/i)
  if (!match) {
    return null
  }
  const rawValue = match[1].trim()
  if (!rawValue) {
    return null
  }
  const quotedValue = parseQuotedConfigValue(rawValue)
  if (quotedValue !== null) {
    return quotedValue
  }
  const value = stripInlineConfigComment(rawValue).trim()
  return value || null
}

function parseQuotedConfigValue(rawValue: string): string | null {
  if (rawValue[0] !== '"') {
    return null
  }
  let out = ''
  for (let index = 1; index < rawValue.length; index += 1) {
    const char = rawValue[index]
    if (char === '\\' && index + 1 < rawValue.length) {
      index += 1
      const escaped = rawValue[index]
      if (escaped === 'n') {
        out += '\n'
      } else if (escaped === 't') {
        out += '\t'
      } else if (escaped === 'b') {
        out += '\b'
      } else {
        out += escaped
      }
      continue
    }
    if (char === '"') {
      const trailing = rawValue.slice(index + 1).trim()
      if (trailing && !trailing.startsWith('#') && !trailing.startsWith(';')) {
        return null
      }
      return out
    }
    out += char
  }
  return null
}

function stripInlineConfigComment(value: string): string {
  let out = ''
  let inQuotes = false
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (char === '\\' && index + 1 < value.length) {
      index += 1
      const escaped = value[index]
      out += escaped === 'n' ? '\n' : escaped === 't' ? '\t' : escaped === 'b' ? '\b' : escaped
      continue
    }
    if (char === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (!inQuotes && (char === '#' || char === ';')) {
      break
    }
    out += char
  }
  return out.trim()
}
