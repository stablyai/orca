import { realpath } from 'node:fs/promises'
import { isVibeSourceFileError } from './vibe-stored-session-error'
import { vibeMetadataFile } from './vibe-metadata-file'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parse, TomlError } from 'smol-toml'

export async function readVibeHomeConfig(home: string) {
  // Vibe follows a linked config.toml (dotfiles); bound and pin the file it names.
  const path = await realpath(join(home, 'config.toml')).catch((error: unknown) => {
    if (isVibeSourceFileError(error)) {
      return null
    }
    throw error
  })
  const file = path ? await vibeMetadataFile(dirname(path), basename(path), 1024 * 1024) : null
  const contents = await file?.read()
  try {
    return contents ? parse(contents.toString('utf8')) : {}
  } catch (error) {
    if (error instanceof TomlError) {
      return {}
    }
    throw error
  }
}

export function configuredVibeSessionSaveDir(
  home: string,
  cwd: string,
  config: Awaited<ReturnType<typeof readVibeHomeConfig>>
): string {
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
    return saved === '~'
      ? homedir()
      : saved.startsWith('~/')
        ? join(homedir(), saved.slice(2))
        : resolve(cwd, saved)
  }
  return join(home, 'logs', 'session')
}

/** Vibe's `session_logging`: earlier folders are `<save_dir>/<prefix>_*`, beside `unified`. */
export async function readVibeSessionLogging(home: string) {
  const config = await readVibeHomeConfig(home)
  const logging = config.session_logging
  const prefix =
    logging &&
    typeof logging === 'object' &&
    !Array.isArray(logging) &&
    'session_prefix' in logging &&
    typeof logging.session_prefix === 'string'
      ? logging.session_prefix
      : 'session'
  return { saveDir: (cwd: string) => configuredVibeSessionSaveDir(home, cwd, config), prefix }
}

export async function vibeSessionSaveDir(home: string, cwd = home): Promise<string> {
  return (await readVibeSessionLogging(home)).saveDir(cwd)
}

export async function vibeSessionRoot(home: string, cwd = home): Promise<string> {
  return join(await vibeSessionSaveDir(home, cwd), 'unified')
}
