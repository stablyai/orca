import { readFile, readdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { powerShellProfilePaths } from '../../../pty/shell-startup/powershell-profile-env'

async function mentionsHome(path: string): Promise<boolean> {
  try {
    // Avoid opening pipes and reading unbounded profiles during startup.
    const file = await stat(path)
    if (!file.isFile() || file.size > 256 * 1024) {
      return true
    }
    const bytes = await readFile(path)
    const text = bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8')
    // A redirect can put the real assignment outside the home directory.
    return /CODEX_HOME|ZDOTDIR/i.test(text)
  } catch (error) {
    return !isDefinitiveAbsence(error)
  }
}

// Defer to full routing on any hint of a custom home. Never parse or execute shell expressions here.
export async function mayHaveShellCodexHome(overrides?: NodeJS.ProcessEnv): Promise<boolean> {
  if (
    overrides &&
    ['HOME', 'USERPROFILE', 'SHELL', 'XDG_CONFIG_HOME', 'CODEX_HOME'].some(
      (key) => key in overrides
    )
  ) {
    return true
  }
  const windows = process.platform === 'win32'
  const home = windows ? process.env.USERPROFILE : process.env.HOME
  if (!home) {
    return false
  }
  const shell = windows ? 'bash' : basename(process.env.SHELL || 'zsh').toLowerCase()
  const paths = windows ? powerShellProfilePaths(home).flat() : []
  if (shell === 'bash') {
    paths.push(...['.bash_profile', '.bash_login', '.profile'].map((file) => join(home, file)))
  } else if (shell === 'zsh') {
    paths.push(...['.zshenv', '.zprofile', '.zshrc', '.zlogin'].map((file) => join(home, file)))
  } else if (shell === 'fish') {
    const fish = join(process.env.XDG_CONFIG_HOME?.trim() || join(home, '.config'), 'fish')
    paths.push(join(fish, 'config.fish'))
    const dir = join(fish, 'conf.d')
    try {
      const snippets = await readdir(dir)
      paths.push(
        ...snippets.filter((file) => file.endsWith('.fish')).map((file) => join(dir, file))
      )
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return true
      }
    }
  }
  return (await Promise.all(paths.map(mentionsHome))).some(Boolean)
}
