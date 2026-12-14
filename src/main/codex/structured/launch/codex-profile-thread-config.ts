import { readFile } from 'node:fs/promises'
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
  const text = await readFile(file, 'utf8').catch(() => {
    throw new Error(codexProfileMissingMessage(profile, file))
  })
  try {
    return parseToml(text)
  } catch (error) {
    throw new Error(
      `Codex profile "${profile}" could not be read: ${file} is not valid TOML (${error instanceof Error ? error.message : String(error)}). Orca did not start Codex.`
    )
  }
}
