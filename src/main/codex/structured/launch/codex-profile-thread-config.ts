import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import {
  codexProfileFileName,
  codexProfileInvalidMessage,
  isCodexProfileName
} from '../../../../shared/agent-launch/startup/codex-profile'
import {
  assertCodexProfileFile,
  codexProfileUnreadableMessage
} from '../../configuration/homes/codex-managed-home-profiles'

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
    throw new Error(codexProfileInvalidMessage(profile))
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
