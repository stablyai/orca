import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse, TomlError } from 'smol-toml'

export async function vibeSessionRoot(home: string, cwd = home): Promise<string> {
  try {
    const config = parse(await readFile(join(home, 'config.toml'), 'utf8'))
    const logging = config.session_logging
    if (
      logging &&
      typeof logging === 'object' &&
      !Array.isArray(logging) &&
      'save_dir' in logging &&
      typeof logging.save_dir === 'string' &&
      logging.save_dir.trim()
    ) {
      const saved = logging.save_dir
      return join(
        saved === '~'
          ? homedir()
          : saved.startsWith('~/')
            ? join(homedir(), saved.slice(2))
            : resolve(cwd, saved),
        'unified'
      )
    }
  } catch (error) {
    if (
      !(error instanceof Error && 'code' in error && error.code === 'ENOENT') &&
      !(error instanceof TomlError)
    ) {
      throw error
    }
  }
  return join(home, 'logs', 'session', 'unified')
}
