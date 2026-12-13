import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { basename, delimiter, isAbsolute, resolve } from 'node:path'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { isRunnableCommandAsync } from '../../../shared/shell/command-resolution/cli-fs-reads'
import {
  getExecutableNames,
  normalizePathEntry
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { agentModelCatalogScriptEntry } from './agent-model-catalog-script-entry'

// Config files are small; anything larger keeps the cheaper file-identity stamp.
export const MAX_HASHED_CONFIG_BYTES = 1024 * 1024
const CATALOG_ENV =
  /^(OPENAI|CODEX|ANTHROPIC|CLAUDE|OPENCODE|PI|GROK|XAI|GEMINI|GOOGLE|AWS|AZURE|ANTIGRAVITY|AGY)_|_(API_KEY|AUTH_TOKEN|ACCESS_TOKEN|BASE_URL|ENDPOINT)$/i

async function fileStamp(
  path: string,
  byContent = false,
  onBytes?: (bytes: Buffer) => void
): Promise<unknown> {
  try {
    const target = await realpath(path)
    if (!byContent) {
      const info = await stat(target)
      return [target, info.ino, info.size, info.ctimeMs, info.mtimeMs]
    }
    const opened = await openLocalRegularFile(target).catch(() => null)
    if (!opened) {
      const info = await stat(target)
      return [target, info.ino, info.size, info.ctimeMs, info.mtimeMs]
    }
    const { handle, stats: info } = opened
    const identity = [target, info.ino, info.size, info.ctimeMs, info.mtimeMs]
    try {
      if (info.size > MAX_HASHED_CONFIG_BYTES) {
        return identity
      }
      // A launch may atomically rewrite settings with identical bytes; a new inode or time with the
      // same bytes must not look like a change, or every probe would expire its own listing.
      const bytes = await readLocalFileBounded(handle, MAX_HASHED_CONFIG_BYTES, info.size)
      onBytes?.(bytes)
      const digest = createHash('sha256').update(bytes).digest('hex')
      return [target, 'sha256', digest]
    } catch {
      // A config that grew past the cap or cannot be read (e.g. Windows EBUSY) keeps the identity stamp.
      return identity
    } finally {
      await handle.close().catch(() => undefined)
    }
  } catch {
    return [path, 'unknown']
  }
}

/** Observe install/config identity without running the CLI; config contents are only hashed. */
export async function agentModelCatalogInputStamp(input: {
  command: string
  prefixArgs?: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
  configFiles?: readonly string[]
  referencedFileFor?: (bytes: Buffer) => string | undefined
  credentialFiles?: readonly string[]
  onConfigFileRead?: (file: string, bytes: Buffer) => void
}): Promise<string> {
  const pathEnv = input.env.PATH ?? input.env.Path ?? ''
  let executable = resolve(input.cwd, input.command)
  if (!isAbsolute(input.command) && !/[\\/]/.test(input.command)) {
    search: for (const entry of pathEnv.split(delimiter)) {
      const directory = normalizePathEntry(process.platform, entry)
      for (const name of getExecutableNames(process.platform, input.command)) {
        const candidate = resolve(input.cwd, directory, name)
        if (await isRunnableCommandAsync(process.platform, candidate)) {
          executable = candidate
          break search
        }
      }
    }
  }
  const interpreter = basename(input.command)
    .replace(/\.exe$/i, '')
    .toLowerCase()
  const operand = agentModelCatalogScriptEntry(interpreter, input.prefixArgs ?? [])
  const script = operand ? resolve(input.cwd, operand) : undefined
  const env = Object.entries(input.env)
    .filter(([key]) => CATALOG_ENV.test(key))
    .sort(([left], [right]) => left.localeCompare(right))
  return createHash('sha256')
    .update(
      JSON.stringify([
        await fileStamp(executable),
        script ? await fileStamp(script) : null,
        input.prefixArgs ?? [],
        env,
        await Promise.all(
          (input.configFiles ?? []).map(async (file) => {
            let referenced: string | undefined
            const stamp = await fileStamp(resolve(input.cwd, file), true, (bytes) => {
              input.onConfigFileRead?.(file, bytes)
              referenced = input.referencedFileFor?.(bytes)
            })
            return referenced ? [stamp, await fileStamp(referenced, true)] : stamp
          })
        ),
        await Promise.all(
          (input.credentialFiles ?? []).map((file) => fileStamp(resolve(input.cwd, file)))
        )
      ])
    )
    .digest('hex')
}
