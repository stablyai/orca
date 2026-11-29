// Where a bot's tools file lives, and the address it gives one credential, read without the editor's
// checks so the relay can compare it with the sealed one.
import { lstat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { botsRootFolder } from './bot-home'
import {
  readContainedRegularFileText,
  resolvePhysicalPathUnderRoot,
  withPinnedRealDirectory
} from './bot-home-physical-containment'

export const botToolsPath = (folder: string): string => join(folder, '.orca', 'bot-tools.json')

/** Managed bots root when `folder` lives under it (or `botsRoot` is supplied); else `folder` itself. */
export function effectiveBotToolsRoot(folder: string, botsRoot?: string): string {
  if (botsRoot !== undefined) {
    return botsRoot
  }
  const defaultRoot = botsRootFolder()
  return isPathInsideOrEqual(defaultRoot, folder) ? defaultRoot : folder
}

async function assertRegularOrMissingInPinnedDir(path: string): Promise<void> {
  const entry = await lstat(path).catch((error: unknown) => {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return null
    }
    throw error
  })
  if (entry && (entry.isSymbolicLink() || !entry.isFile())) {
    throw new Error('bot_home_symlink_escape')
  }
}

export async function withPinnedToolsFile<T>(
  folder: string,
  botsRoot: string | undefined,
  fn: (pinnedToolsFilePath: string) => Promise<T> | T
): Promise<T> {
  const logicalRoot = effectiveBotToolsRoot(folder, botsRoot)
  const realToolsFile = await resolvePhysicalPathUnderRoot(logicalRoot, botToolsPath(folder))
  return withPinnedRealDirectory(
    dirname(realToolsFile),
    logicalRoot,
    async (pinnedOrcaDir) => {
      const pinnedToolsFile = join(pinnedOrcaDir, basename(realToolsFile))
      await assertRegularOrMissingInPinnedDir(pinnedToolsFile)
      await assertRegularOrMissingInPinnedDir(`${pinnedToolsFile}.orca-guarded`)
      return fn(pinnedToolsFile)
    },
    { syncAfter: true }
  )
}

const ToolsFile = lazyZodSchema(() =>
  z.object({
    servers: z.array(z.unknown())
  })
)
const NamedTool = lazyZodSchema(() => z.object({ url: z.string(), credential: z.string() }))

/** The URL of the tool in `folder`'s tools file that names `credentialId`, or null when none does. */
export async function botToolUrlOf(
  folder: string,
  credentialId: string,
  botsRoot?: string
): Promise<string | null> {
  let file: unknown
  try {
    const text = await readContainedRegularFileText(
      botToolsPath(folder),
      effectiveBotToolsRoot(folder, botsRoot)
    )
    if (text === null) {
      return null
    }
    file = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = ToolsFile.safeParse(file)
  for (const server of parsed.success ? parsed.data.servers : []) {
    const tool = NamedTool.safeParse(server)
    if (tool.success && tool.data.credential === credentialId) {
      return tool.data.url
    }
  }
  return null
}
