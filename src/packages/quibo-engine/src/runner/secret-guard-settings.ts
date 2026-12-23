import { randomUUID } from 'node:crypto'
import { appendFile, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import type { Exec } from './orca/orca-cli'

const GUARD = join(__dirname, '../../hooks/secret-guard.mjs')
const SETTINGS = '.claude/settings.local.json'
const MATCHER = 'Bash|PowerShell|Read|Grep|Monitor'

const settingsSchema = z.looseObject({
  hooks: z.looseObject({ PreToolUse: z.array(z.unknown()).optional() }).optional()
})
type Settings = z.infer<typeof settingsSchema>

const quoted = (path: string): string => `'${path.replaceAll('\\', '/').replaceAll("'", `'\\''`)}'`

const guardEntry = () => ({
  matcher: MATCHER,
  hooks: [
    {
      type: 'command',
      shell: 'bash',
      // Claude Code runs the tool after any failure but exit 2, so a missing guard must also give 2.
      command: `${quoted(process.execPath)} ${quoted(GUARD)} || exit 2`
    }
  ]
})

const isGuard = (entry: unknown): boolean =>
  JSON.stringify(entry)?.includes('/hooks/secret-guard.mjs') ?? false

const kindOf = async (path: string) => {
  const found = await lstat(path).catch(() => null)
  return !found ? 'missing' : found.isDirectory() ? 'folder' : found.isFile() ? 'file' : 'other'
}

/** Throws when the file is not one we can add to without losing something. */
async function readSettings(file: string): Promise<Settings> {
  const kind = await kindOf(file)
  if (kind === 'missing') {
    return {}
  }
  if (kind !== 'file') {
    throw new Error('it is not a plain file')
  }
  try {
    return settingsSchema.parse(JSON.parse(await readFile(file, 'utf8')))
  } catch {
    // The parser's own message quotes the file.
    throw new Error('it is not valid settings JSON')
  }
}

async function writeSettings(file: string, settings: Settings): Promise<void> {
  const mode = (await lstat(file).catch(() => null))?.mode ?? 0o600
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode, flag: 'wx' })
  await rename(temporary, file)
}

/** An untracked file would count as unsaved work and be committed by the agent. */
async function hideFromGit(exec: Exec, workspace: string): Promise<void> {
  const git = (...args: string[]) => exec('git', args, workspace)
  const exclude = await git('rev-parse', '--git-path', 'info/exclude')
  if (exclude.code !== 0) {
    return
  }
  if ((await git('ls-files', '--error-unmatch', '--', SETTINGS)).code === 0) {
    throw new Error('the repository tracks it')
  }
  if ((await git('check-ignore', '-q', '--', SETTINGS)).code === 0) {
    return
  }
  const file = resolve(workspace, exclude.stdout.trim())
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, `\n**/${SETTINGS}\n`)
}

/** Adds the guard next to the hooks a workspace already has. A run goes on, with a warning, without it. */
export async function installSecretGuard(exec: Exec, workspace: string): Promise<void> {
  try {
    const folder = join(workspace, '.claude')
    await mkdir(folder).catch(() => {})
    // Never through a symlink: a repository could point one anywhere.
    if ((await kindOf(folder)) !== 'folder') {
      throw new Error('.claude is not a plain folder')
    }
    const file = join(workspace, SETTINGS)
    const settings = await readSettings(file)
    await hideFromGit(exec, workspace)
    const others = (settings.hooks?.PreToolUse ?? []).filter((entry) => !isGuard(entry))
    const hooks = { ...settings.hooks, PreToolUse: [...others, guardEntry()] }
    await writeSettings(file, { ...settings, hooks })
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    console.error(`[runner] no secret guard in ${workspace}: could not add to ${SETTINGS}, ${why}`)
  }
}

/** For a person's own folder, which stays after the run. */
export async function removeSecretGuard(workspace: string): Promise<void> {
  const file = join(workspace, SETTINGS)
  const settings = await readSettings(file).catch(() => null)
  const entries = settings?.hooks?.PreToolUse
  if (!settings || !entries?.some(isGuard)) {
    return
  }
  const { PreToolUse: _, ...events } = settings.hooks ?? {}
  const { hooks: __, ...rest } = settings
  const kept = entries.filter((entry) => !isGuard(entry))
  const hooks = kept.length > 0 ? { ...events, PreToolUse: kept } : events
  const left = Object.keys(hooks).length > 0 ? { ...rest, hooks } : rest
  await (Object.keys(left).length > 0 ? writeSettings(file, left) : rm(file, { force: true }))
}
