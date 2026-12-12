import { resolve } from 'node:path'

const VALUE_OPTIONS = new Set([
  '-c',
  '--config',
  '--enable',
  '--disable',
  '-m',
  '--model',
  '-p',
  '--profile',
  '-a',
  '--ask-for-approval',
  '-s',
  '--sandbox',
  '--add-dir',
  '-i',
  '--image',
  '--local-provider',
  '--remote',
  '--remote-auth-token-env',
  '-o',
  '--output-last-message',
  '--output-schema',
  '--color',
  '--base',
  '--commit',
  '--title'
])
const SWITCHES = new Set([
  '--search',
  '--oss',
  '--full-auto',
  '--dangerously-bypass-approvals-and-sandbox',
  '--yolo',
  '--approve-for-me',
  '--not-so-yolo',
  '--dangerously-bypass-hook-trust',
  '--worktree',
  '--strict-config',
  '--no-alt-screen',
  '--no-daemon',
  '--help',
  '-h',
  '--version',
  '-V',
  '--last',
  '--all',
  '--json',
  '--skip-git-repo-check',
  '--ephemeral',
  '--uncommitted'
])

function isDirectoryOption(token: string | undefined): boolean {
  return token === '--cd' || token?.startsWith('--cd=') === true || token?.startsWith('-C') === true
}

export function codexCommandDirectory(
  args: readonly string[],
  staticArgs: readonly boolean[],
  shellCwd: string | undefined
): { cwd: string | undefined; known: boolean } {
  let cwd = shellCwd
  let known = true
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '--') {
      break
    }
    if (!staticArgs[index]) {
      known = false
      continue
    }
    const option = token.startsWith('--')
      ? token.split('=', 1)[0]
      : /^-[cCmapsio].+/.test(token)
        ? token.slice(0, 2)
        : token
    if (option === '-C' || option === '--cd' || VALUE_OPTIONS.has(option)) {
      const inline =
        token === option
          ? undefined
          : token.slice(option.length + (token[option.length] === '=' ? 1 : 0))
      const valueIndex = inline === undefined ? ++index : index
      const value = inline ?? args[valueIndex]
      if (value === undefined || !staticArgs[valueIndex]) {
        known = false
        continue
      }
      if (option === '-C' || option === '--cd') {
        cwd = resolve(shellCwd ?? process.cwd(), value)
      }
    } else if (token.startsWith('-') && !SWITCHES.has(option) && !token.includes('=')) {
      // An unknown option may consume the next selector or hide -C in a short-option cluster.
      if ((!token.startsWith('--') && token.includes('C')) || isDirectoryOption(args[index + 1])) {
        return { cwd, known: false }
      }
    }
  }
  return { cwd, known }
}
