import { commandName } from './shell-command-words'

const CWD_CHANGING_LAUNCHERS = new Set([
  'chroot',
  'bwrap',
  'unshare',
  'systemd-run',
  'sudo',
  'wsl',
  'wsl.exe'
])
const PACKAGE_RUNNERS = new Set(['npm', 'pnpm', 'pn', 'yarn', 'bun', 'npx', 'pnpx', 'pnx', 'bunx'])
const PACKAGE_RUNNER_SUBCOMMANDS = new Map<string, ReadonlySet<string>>([
  ['npm', new Set(['exec', 'x'])],
  ['pnpm', new Set(['dlx', 'exec'])],
  ['pn', new Set(['dlx', 'exec'])],
  ['yarn', new Set(['dlx', 'exec'])],
  ['bun', new Set(['x'])]
])
// Only these runners accept `-p <pkg>`; npm reads `-p` as `--parseable` and pnpm/pn only take `--package`.
const SHORT_PACKAGE_FLAG_RUNNERS = new Set(['npx', 'bunx', 'bun', 'yarn'])
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** True if any launcher prefix before the agent binary can change working directory or mount namespace. */
export function launcherChangesCwd(prefixWords: readonly string[]): boolean {
  let launcher = ''
  let skipNext = false
  for (const word of prefixWords) {
    if (skipNext) {
      skipNext = false
      continue
    }
    if (launcher === 'env') {
      if (word === '--') {
        launcher = ''
        continue
      }
      if (word.startsWith('-')) {
        if (
          word === '-C' ||
          word === '--chdir' ||
          word.startsWith('--chdir=') ||
          word === '-S' ||
          word === '--split-string' ||
          word.startsWith('--split-string=') ||
          (!word.startsWith('--') && /[CS]/.test(word.slice(1)))
        ) {
          return true
        }
        if (word === '--unset' || word === '-u' || /^-[iv0]+u$/.test(word)) {
          skipNext = true
        }
        continue
      }
      if (ENV_ASSIGNMENT.test(word)) {
        continue
      }
    } else if (PACKAGE_RUNNERS.has(launcher)) {
      if (word === '--') {
        launcher = ''
        continue
      }
      if (word.startsWith('-')) {
        if (packageRunnerFlagChangesCwd(word)) {
          return true
        }
        if (word === '--package' || (word === '-p' && SHORT_PACKAGE_FLAG_RUNNERS.has(launcher))) {
          skipNext = true
        }
        continue
      }
      if (PACKAGE_RUNNER_SUBCOMMANDS.get(launcher)?.has(word)) {
        continue
      }
    }
    if (ENV_ASSIGNMENT.test(word) || word.startsWith('-')) {
      continue
    }
    const name = commandName(word)
    if (CWD_CHANGING_LAUNCHERS.has(name)) {
      return true
    }
    launcher = name
  }
  return false
}

function packageRunnerFlagChangesCwd(word: string): boolean {
  return (
    word.startsWith('-C') ||
    word === '--cwd' ||
    word.startsWith('--cwd=') ||
    word === '--prefix' ||
    word.startsWith('--prefix=') ||
    word === '--dir' ||
    word.startsWith('--dir=') ||
    word.startsWith('-w') ||
    word === '--workspace' ||
    word.startsWith('--workspace=') ||
    word === '--workspaces' ||
    word.startsWith('-F') ||
    word === '--filter' ||
    word.startsWith('--filter=') ||
    word === '-r' ||
    word === '--recursive'
  )
}
