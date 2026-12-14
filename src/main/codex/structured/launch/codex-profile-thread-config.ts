import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import {
  codexProfileFileName,
  codexProfileMissingMessage,
  isCodexProfileName
} from '../../../../shared/agent-launch/startup/codex-profile'

/**
 * The settings a Codex chat thread runs with for `profile`. Codex refuses `--profile` on its app
 * server, so a chat sends the profile file as each thread's config, which Codex layers over
 * config.toml as it layers the file for `codex --profile`. A missing file refuses the chat: Codex
 * would otherwise run the thread on its default provider.
 */
export async function readCodexProfileThreadConfig(
  codexHome: string,
  profile: string
): Promise<Record<string, unknown>> {
  if (!isCodexProfileName(profile)) {
    throw new Error(
      `Codex profile "${profile}" is not a valid profile name. Orca did not start Codex.`
    )
  }
  const file = join(codexHome, codexProfileFileName(profile))
  await assertCodexProfileFile(profile, file)
  const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    throw new Error(codexProfileUnreadableMessage(profile, file, error))
  })
  try {
    return parseToml(text)
  } catch (error) {
    throw new Error(
      `Codex profile "${profile}" could not be read: ${file} is not valid TOML (${error instanceof Error ? error.message : String(error)}). Orca did not start Codex.`
    )
  }
}

/** Refuses a profile path that is not a regular file. It checks with stat, so a FIFO is never opened
 *  and a read cannot wait for a writer. stat follows links, so a linked profile needs its source. */
export async function assertCodexProfileFile(profile: string, file: string): Promise<void> {
  const entry = await stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return null
    }
    throw new Error(codexProfileUnreadableMessage(profile, file, error))
  })
  if (!entry?.isFile()) {
    throw new Error(codexProfileMissingMessage(profile, file))
  }
}

function codexProfileUnreadableMessage(
  profile: string,
  file: string,
  error: NodeJS.ErrnoException
): string {
  return `Codex profile "${profile}" could not be read: ${file} (${error.code ?? error.message}). Orca did not start Codex.`
}
