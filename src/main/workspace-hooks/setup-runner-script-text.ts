import {
  isShebangLine,
  parseSetupScriptShebang,
  stripLeadingShebangLine
} from '../../shared/workspace-setup/setup-script-shebang'

// Reject POSIX scripts before cmd can leave setup half-applied.
const WINDOWS_RUNNER_SHEBANG_REFUSAL = [
  'echo Orca setup: this script starts with a "#!" interpreter line, so it needs a POSIX shell. 1>&2',
  'echo Orca setup: this worktree runs setup through cmd.exe, which cannot execute it. 1>&2',
  'echo Orca setup: set the Windows terminal shell to Git Bash, or rewrite the script in cmd syntax. 1>&2',
  'exit /b 1',
  ''
].join('\r\n')

export function buildWindowsRunnerScript(script: string): string {
  // Inherited delayed expansion would consume literal ! characters in user scripts.
  const header = '@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\n'
  let runnerScript = header
  let isFirstLine = true
  let blockDepth = 0

  for (const rawLine of iterateLfScriptLines(script)) {
    const command = rawLine.trim()
    if (isFirstLine) {
      isFirstLine = false
      if (isShebangLine(command)) {
        return `${header}${WINDOWS_RUNNER_SHEBANG_REFUSAL}`
      }
    }
    if (!command) {
      runnerScript += '\r\n'
      continue
    }

    const isStatement = CMD_STATEMENT.test(command)
    if (blockDepth > 0 || isStatement) {
      runnerScript += `${isStatement ? command : `call ${command}`}\r\n`
      blockDepth = Math.max(0, blockDepth + parenDepthChange(command))
      if (blockDepth === 0) {
        runnerScript += EXIT_ON_ERROR
      }
      continue
    }

    // call returns from npm/pnpm batch shims; stop immediately on failure.
    runnerScript += `call ${command}\r\n${EXIT_ON_ERROR}`
  }

  return runnerScript
}

const EXIT_ON_ERROR = 'if errorlevel 1 exit /b %errorlevel%\r\n'

// call cannot run these: `call if` is not a command and `call ::` looks for a label.
const CMD_STATEMENT = /^@*\s*(?:(?:if|for|rem|goto|else)(?![\w.\\-])|[:()])/i
const CMD_COMMENT = /^@*\s*(?:rem(?![\w.\\-])|:)/i

// A multi-line ( ... ) block must stay whole: its lines get no error-level check of their own.
function parenDepthChange(line: string): number {
  if (CMD_COMMENT.test(line)) {
    return 0
  }
  let change = 0
  let quoted = false
  for (let index = 0; index < line.length; index++) {
    const char = line[index]
    if (char === '"') {
      quoted = !quoted
    } else if (quoted) {
      continue
    } else if (char === '^') {
      index++
    } else if (char === '(') {
      change++
    } else if (char === ')') {
      change--
    }
  }
  return change
}

export function* iterateLfScriptLines(script: string): Generator<string> {
  let lineStart = 0

  for (let index = 0; index < script.length; index++) {
    if (script.charCodeAt(index) !== 10) {
      continue
    }
    const lineEnd = index > lineStart && script.charCodeAt(index - 1) === 13 ? index - 1 : index
    yield script.slice(lineStart, lineEnd)
    lineStart = index + 1
  }

  if (lineStart <= script.length) {
    yield script.slice(lineStart)
  }
}

export function buildPosixRunnerScript(script: string): string {
  // bash <path> ignores shebang flags; replay them explicitly.
  const shebang = parseSetupScriptShebang(script)
  const declaredOptions = shebang?.shellOptions.length
    ? `set ${shebang.shellOptions.join(' ')}\n`
    : ''
  const body = shebang ? stripLeadingShebangLine(script) : script
  return `#!/usr/bin/env bash\nset -e\n${declaredOptions}${normalizeCrlfScriptLineEndings(body)}\n`
}

function normalizeCrlfScriptLineEndings(script: string): string {
  let crlfStart = script.indexOf('\r\n')
  if (crlfStart === -1) {
    return script
  }

  let normalized = script.slice(0, crlfStart)
  let chunkStart = crlfStart + 2
  normalized += '\n'
  crlfStart = script.indexOf('\r\n', chunkStart)

  while (crlfStart !== -1) {
    normalized += script.slice(chunkStart, crlfStart)
    normalized += '\n'
    chunkStart = crlfStart + 2
    crlfStart = script.indexOf('\r\n', chunkStart)
  }

  return `${normalized}${script.slice(chunkStart)}`
}
