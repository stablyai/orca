import { realpath } from 'node:fs/promises'
import { isVibeSourceFileError } from './vibe-stored-session-error'
import { vibeMetadataFile } from './vibe-metadata-file'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parse, TomlError, type TomlTable } from 'smol-toml'

type VibeHomeConfig = TomlTable

/** `rejected`: a config.toml exists but is not a readable regular file within the bound. */
export async function observeVibeHomeConfig(
  home: string
): Promise<{ config: VibeHomeConfig; status: 'read' | 'absent' | 'rejected' }> {
  // An editor's atomic save replaces the file between observation and read: observe it again.
  for (let attempt = 0; attempt < 5; attempt++) {
    let path: string
    try {
      // Vibe follows a linked config.toml (dotfiles); bound and pin the file it names.
      path = await realpath(join(home, 'config.toml'))
    } catch (error) {
      if (!isVibeSourceFileError(error)) {
        throw error
      }
      const absent = error.code === 'ENOENT' || error.code === 'ENOTDIR'
      return { config: {}, status: absent ? 'absent' : 'rejected' }
    }
    const file = await vibeMetadataFile(dirname(path), basename(path), 1024 * 1024)
    const contents = await file?.read()
    if (contents) {
      try {
        return { config: parse(contents.toString('utf8')), status: 'read' }
      } catch (error) {
        if (error instanceof TomlError) {
          return { config: {}, status: 'read' }
        }
        throw error
      }
    }
  }
  return { config: {}, status: 'rejected' }
}

export async function readVibeHomeConfig(home: string): Promise<VibeHomeConfig> {
  return (await observeVibeHomeConfig(home)).config
}

export function configuredVibeSessionSaveDir(
  home: string,
  cwd: string,
  config: VibeHomeConfig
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
  const { config, status } = await observeVibeHomeConfig(home)
  const logging = config.session_logging
  const prefix =
    logging &&
    typeof logging === 'object' &&
    !Array.isArray(logging) &&
    'session_prefix' in logging &&
    typeof logging.session_prefix === 'string'
      ? logging.session_prefix
      : 'session'
  return {
    saveDir: (cwd: string) => configuredVibeSessionSaveDir(home, cwd, config),
    prefix,
    status
  }
}

export async function vibeSessionSaveDir(home: string, cwd = home): Promise<string> {
  return (await readVibeSessionLogging(home)).saveDir(cwd)
}

export async function vibeSessionRoot(home: string, cwd = home): Promise<string> {
  return join(await vibeSessionSaveDir(home, cwd), 'unified')
}
