import { readFile } from 'node:fs/promises'
import { vibeMetadataFile } from './vibe-metadata-file'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse, TomlError } from 'smol-toml'

export async function readVibeHomeConfig(home: string) {
  const file = await vibeMetadataFile(home, 'config.toml', 1024 * 1024)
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

export function configuredVibeSessionRoot(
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
    return join(
      saved === '~'
        ? homedir()
        : saved.startsWith('~/')
          ? join(homedir(), saved.slice(2))
          : resolve(cwd, saved),
      'unified'
    )
  }
  return join(home, 'logs', 'session', 'unified')
}

export async function vibeSessionRoot(home: string, cwd = home): Promise<string> {
  try {
    return configuredVibeSessionRoot(
      home,
      cwd,
      parse(await readFile(join(home, 'config.toml'), 'utf8'))
    )
  } catch (error) {
    if (
      !(error instanceof TomlError) &&
      !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
    ) {
      throw error
    }
    return configuredVibeSessionRoot(home, cwd, {})
  }
}
