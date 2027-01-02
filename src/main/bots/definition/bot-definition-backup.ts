// Local backup and restore of a bot's portable definition in a user-chosen directory: SOUL.md, its
// own private skill folders, selected memory/ files and linked Folder Projects. Nothing here reads
// sessions, browser profiles or tool credentials.
import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BOT_NAME_MAX_LENGTH, type Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  BOT_PORTABLE_DEFINITION_FILES_MAX,
  BOT_PORTABLE_DEFINITION_INVALID_ERROR,
  BOT_PORTABLE_DEFINITION_KIND,
  BOT_PORTABLE_DEFINITION_NEWER_ERROR,
  BOT_PORTABLE_DEFINITION_PATH_ERROR,
  BOT_PORTABLE_DEFINITION_SCHEMA_VERSION,
  BOT_PORTABLE_DEFINITION_SIZE_ERROR,
  BOT_PORTABLE_DEFINITION_TOTAL_BYTES_MAX,
  botDefinitionFileName,
  parseBotPortableDefinition,
  type BotDefinitionSkillFile,
  type BotPortableDefinition
} from '#shared/bots/projects/bot-portable-definition'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isRuntimePathAbsolute } from '#shared/file-access/cross-platform-path'
import { validateSkillPackagePath } from '#shared/skills/packages/skill-package-manifest'
import type { BotCreateParams } from '#shared/rpc-contract/bots-params'
import { InvalidArgumentError } from '../../runtime/rpc/rpc-argument-errors'
import type { BotController } from '../core/bot-controller'
import { BOT_MEMORY_SEED, botHomeFolder } from '../workspaces/bot-home'
import { ownPath, validPartName } from '../sharing/bot-share-own-path'
import { ownSkillFiles } from '../sharing/bot-share-skills'
import { linkBotOwnSkills, readBotOwnSkills } from '../skills/bot-own-skills'
import {
  botLinkedProjectFromProject,
  type BotLinkedProjectView
} from '#shared/bots/projects/bot-linked-projects'
import {
  botLinkedProjectViews,
  botProjectCatalog,
  relinkBotProjectSkills,
  type BotProjectLinksRuntime
} from '../projects/bot-project-links'

type BotDefinitionRuntime = Omit<BotProjectLinksRuntime, 'parts'> & {
  parts: {
    bots: {
      records: Pick<
        BotController,
        'assertEnabled' | 'create' | 'delete' | 'list' | 'update' | 'endFirstRun'
      >
    }
    catalog: BotProjectLinksRuntime['parts']['catalog']
  }
}

type BotDefinitionExportParams = {
  botId: string
  directory: string
  skills?: readonly string[]
  memory?: readonly string[]
}

type BotDefinitionRestoreParams = {
  filePath: string
  agent?: BotCreateParams['agent']
}

type BotDefinitionExportResult = {
  botId: string
  fileName: string
  filePath: string
  skills: string[]
  memory: string[]
  projectCount: number
}

type BotDefinitionRestoreResult = {
  bot: Bot
  projects: BotLinkedProjectView[]
  restored: { skills: string[]; memory: string[] }
}

const MAX_BACKUP_FILE_BYTES = Math.ceil(BOT_PORTABLE_DEFINITION_TOTAL_BYTES_MAX * 1.4) + 2_097_152

function definitionError(code: string): InvalidArgumentError {
  if (code === BOT_PORTABLE_DEFINITION_NEWER_ERROR) {
    return new InvalidArgumentError(
      'This backup was made by a newer Orca. Update Orca to restore it.'
    )
  }
  if (code === BOT_PORTABLE_DEFINITION_SIZE_ERROR) {
    return new InvalidArgumentError('This backup is too large to restore.')
  }
  if (code === BOT_PORTABLE_DEFINITION_PATH_ERROR) {
    return new InvalidArgumentError('This backup contains an unsafe file path.')
  }
  if (code === BOT_PORTABLE_DEFINITION_INVALID_ERROR) {
    return new InvalidArgumentError('This file is not a valid Orca bot backup.')
  }
  return new InvalidArgumentError('This file is not a valid Orca bot backup.')
}

function requireAbsolutePath(value: string, what: string): string {
  const path = value.trim()
  if (!path || !isRuntimePathAbsolute(path) || /\p{Cc}/u.test(path)) {
    throw new InvalidArgumentError(`${what} must be an absolute path.`)
  }
  return path
}

/** Keep requested names only (absent means all), refusing names the home does not hold. */
function selectedNames(
  kind: 'skill' | 'memory',
  requested: readonly string[] | undefined,
  available: ReadonlySet<string>
): string[] {
  if (requested === undefined) {
    return [...available].sort((left, right) => left.localeCompare(right, 'en-US'))
  }
  const names = new Set<string>()
  for (const raw of requested) {
    const name = raw.trim()
    if (!available.has(name)) {
      throw new InvalidArgumentError(`No ${kind} named ${raw}.`)
    }
    names.add(name)
  }
  return [...names].sort((left, right) => left.localeCompare(right, 'en-US'))
}

function addBytes(total: number, bytes: number): number {
  const next = total + bytes
  if (next > BOT_PORTABLE_DEFINITION_TOTAL_BYTES_MAX) {
    throw definitionError(BOT_PORTABLE_DEFINITION_SIZE_ERROR)
  }
  return next
}

const CREDENTIAL_FILE_NAMES = new Set([
  '.env',
  '.git-credentials',
  '.netrc',
  '.npmrc',
  '.pypirc',
  'credential.json',
  'credentials',
  'credentials.json',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_rsa',
  'secret.json',
  'secrets.json'
])

function isCredentialLikeSkillFile(path: string): boolean {
  const name = path.split('/').at(-1)?.toLowerCase() ?? ''
  return (
    CREDENTIAL_FILE_NAMES.has(name) ||
    (name.startsWith('.env.') && !name.endsWith('.example') && !name.endsWith('.sample')) ||
    /\.(?:key|p12|pem|pfx)$/.test(name) ||
    name.endsWith('-credentials.json') ||
    name.endsWith('_credentials.json')
  )
}

function assertExportableDefinition(definition: BotPortableDefinition): void {
  try {
    parseBotPortableDefinition(definition)
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    throw new InvalidArgumentError(
      code === BOT_PORTABLE_DEFINITION_SIZE_ERROR
        ? 'This bot definition is too large to back up.'
        : 'This bot definition cannot be represented in a portable backup. Check SOUL.md, skills and selected memory files.'
    )
  }
}

async function readOwnSkills(
  home: string,
  requested: readonly string[] | undefined
): Promise<{ names: string[]; skills: BotPortableDefinition['skills'] }> {
  const own = await readBotOwnSkills(home)
  const unsupported = own.skills
    .filter((skill) => !validPartName(skill.entry))
    .map((skill) => skill.entry)
  if (requested === undefined && unsupported.length > 0) {
    throw new InvalidArgumentError(
      `Skill folders cannot be backed up unless their names use lowercase letters, digits and dashes: ${unsupported.map((name) => `skills/${name}`).join(', ')}. Rename them or choose skills explicitly.`
    )
  }
  const available = new Map(
    own.skills
      .filter((skill) => validPartName(skill.entry))
      .map((skill) => [skill.entry, skill.folder] as const)
  )
  const names = selectedNames('skill', requested, new Set(available.keys()))
  const skills: BotPortableDefinition['skills'] = []
  let totalBytes = 0
  for (const name of names) {
    const directory = available.get(name)!
    const files: BotDefinitionSkillFile[] = []
    for (const file of await ownSkillFiles(directory, { includeNestedSkills: true })) {
      try {
        validateSkillPackagePath(file.path)
      } catch {
        throw new InvalidArgumentError(
          `Skill ${name} contains a file path that cannot be restored on every platform (${file.path}); rename or remove it before backing up.`
        )
      }
      if (isCredentialLikeSkillFile(file.path)) {
        throw new InvalidArgumentError(
          `Skill ${name} contains a credential-like file (${file.path}); move or remove it before backing up.`
        )
      }
      if (files.length >= BOT_PORTABLE_DEFINITION_FILES_MAX) {
        throw definitionError(BOT_PORTABLE_DEFINITION_SIZE_ERROR)
      }
      const bytes = await readFile(join(directory, ...file.path.split('/')))
      totalBytes = addBytes(totalBytes, bytes.length)
      files.push({
        path: file.path,
        executable: file.executable,
        contentBase64: bytes.toString('base64')
      })
    }
    skills.push({ name, files })
  }
  return { names, skills }
}

async function readOwnMemory(
  home: string,
  requested: readonly string[] | undefined
): Promise<{ names: string[]; memory: BotPortableDefinition['memory'] }> {
  const homeInfo = { path: home, real: await realpath(home) }
  const folder = await ownPath(homeInfo, 'memory')
  if (folder === 'linked') {
    throw new InvalidArgumentError(
      'The bot memory folder is a link; back up memory files it holds inside the home.'
    )
  }
  const available = new Set<string>()
  if (folder) {
    let entries: Dirent[]
    try {
      entries = await readdir(folder.own, { withFileTypes: true })
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      entries = []
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) {
        continue
      }
      const topic = entry.name.slice(0, -'.md'.length)
      const file = validPartName(topic) ? await ownPath(homeInfo, 'memory', entry.name) : null
      if (file && file !== 'linked') {
        available.add(topic)
      }
    }
  }
  const names = selectedNames('memory', requested, available)
  const memory: BotPortableDefinition['memory'] = []
  let totalBytes = 0
  for (const topic of names) {
    const file = await ownPath(homeInfo, 'memory', `${topic}.md`)
    if (!file || file === 'linked') {
      throw new InvalidArgumentError(`No memory file named ${topic}.`)
    }
    const text = await readFile(file.own, 'utf8')
    totalBytes = addBytes(totalBytes, new TextEncoder().encode(text).length)
    memory.push({ topic, text })
  }
  return { names, memory }
}

export async function exportBotDefinition(
  runtime: BotDefinitionRuntime,
  params: BotDefinitionExportParams
): Promise<BotDefinitionExportResult> {
  runtime.parts.bots.records.assertEnabled()
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
  if (!bot) {
    throw new InvalidArgumentError('No such bot.')
  }
  const directory = requireAbsolutePath(params.directory, 'The backup directory')
  const home = botHomeFolder(bot)
  const homeInfo = { path: home, real: await realpath(home) }
  const soulPath = await ownPath(homeInfo, 'SOUL.md')
  if (!soulPath || soulPath === 'linked') {
    throw new InvalidArgumentError(
      "SOUL.md is missing or is a link; Orca backs up only the bot's own files."
    )
  }
  const soul = await readFile(soulPath.own, 'utf8')
  const skills = await readOwnSkills(home, params.skills)
  const memory = await readOwnMemory(home, params.memory)
  const catalog = botProjectCatalog(runtime)
  const linkedProjects = (bot.linkedProjects ?? []).map((link) => {
    const project = catalog.projects.find((entry) => entry.id === link.projectId)
    const resolved = project
      ? botLinkedProjectFromProject(project, catalog, LOCAL_EXECUTION_HOST_ID)
      : null
    return resolved?.folders?.length ? resolved : link
  })
  const definition: BotPortableDefinition = {
    schemaVersion: BOT_PORTABLE_DEFINITION_SCHEMA_VERSION,
    kind: BOT_PORTABLE_DEFINITION_KIND,
    name: bot.name,
    agentHint: bot.agent,
    soul,
    skills: skills.skills,
    memory: memory.memory,
    ...(linkedProjects.length ? { projects: linkedProjects } : {}),
    exportedAt: new Date().toISOString()
  }
  assertExportableDefinition(definition)
  const fileName = botDefinitionFileName(bot.folder)
  const filePath = join(directory, fileName)
  const text = `${JSON.stringify(definition, null, 2)}\n`
  if (new TextEncoder().encode(text).length > MAX_BACKUP_FILE_BYTES) {
    throw definitionError(BOT_PORTABLE_DEFINITION_SIZE_ERROR)
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const dirInfo = await stat(directory)
  if (!dirInfo.isDirectory()) {
    throw new InvalidArgumentError('The backup path is not a directory.')
  }
  const tempPath = join(directory, `.${fileName}.${randomUUID()}.tmp`)
  try {
    await writeFile(tempPath, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    if (process.platform !== 'win32') {
      await chmod(tempPath, 0o600)
    }
    await rename(tempPath, filePath)
  } catch (error) {
    await unlink(tempPath).catch(() => undefined)
    throw error
  }
  return {
    botId: bot.id,
    fileName,
    filePath,
    skills: skills.names,
    memory: memory.names,
    projectCount: linkedProjects.length
  }
}

export async function restoreBotDefinition(
  runtime: BotDefinitionRuntime,
  params: BotDefinitionRestoreParams
): Promise<BotDefinitionRestoreResult> {
  runtime.parts.bots.records.assertEnabled()
  const filePath = requireAbsolutePath(params.filePath, 'The backup file')
  const info = await stat(filePath).catch(() => null)
  if (!info || !info.isFile()) {
    throw new InvalidArgumentError('The backup file was not found.')
  }
  if (info.size > MAX_BACKUP_FILE_BYTES) {
    throw definitionError(BOT_PORTABLE_DEFINITION_SIZE_ERROR)
  }
  const text = await readFile(filePath, 'utf8')
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw definitionError(BOT_PORTABLE_DEFINITION_INVALID_ERROR)
  }
  let definition: BotPortableDefinition
  try {
    definition = parseBotPortableDefinition(value)
  } catch (error) {
    throw definitionError(
      error instanceof Error ? error.message : BOT_PORTABLE_DEFINITION_INVALID_ERROR
    )
  }
  const taken = new Set(
    runtime.parts.bots.records.list().map((entry) => entry.name.trim().toLowerCase())
  )
  let name = definition.name
  for (let suffix = 2; taken.has(name.toLowerCase()); suffix += 1) {
    const tail = ` ${suffix}`
    name = `${definition.name.slice(0, BOT_NAME_MAX_LENGTH - tail.length)}${tail}`
  }
  const bot = await runtime.parts.bots.records.create({
    name,
    agent: params.agent ?? definition.agentHint,
    ...(definition.projects?.length ? { linkedProjects: definition.projects } : {})
  })
  try {
    const home = botHomeFolder(bot)
    await writeFile(join(home, 'SOUL.md'), definition.soul, { encoding: 'utf8', mode: 0o600 })
    const skillNames: string[] = []
    let totalBytes = 0
    for (const skill of definition.skills) {
      skillNames.push(skill.name)
      for (const file of skill.files) {
        const bytes = Buffer.from(file.contentBase64, 'base64')
        totalBytes = addBytes(totalBytes, bytes.length)
        const target = join(home, 'skills', skill.name, ...file.path.split('/'))
        await mkdir(dirname(target), { recursive: true, mode: 0o700 })
        await writeFile(target, bytes, { mode: file.executable ? 0o755 : 0o644 })
        if (file.executable && process.platform !== 'win32') {
          await chmod(target, 0o755)
        }
      }
    }
    for (const note of definition.memory) {
      const target = join(home, 'memory', `${note.topic}.md`)
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      await writeFile(target, note.text, { encoding: 'utf8', mode: 0o600 })
    }
    if (definition.memory.length > 0) {
      const memoryPath = join(home, 'MEMORY.md')
      const existing = await readFile(memoryPath, 'utf8').catch(() => BOT_MEMORY_SEED)
      const lines = definition.memory.map(
        ({ topic }) => `- Restored memory: see memory/${topic}.md`
      )
      const suffix = existing.endsWith('\n') ? '' : '\n'
      await writeFile(memoryPath, `${existing}${suffix}${lines.join('\n')}\n`, {
        encoding: 'utf8',
        mode: 0o600
      })
    }
    await linkBotOwnSkills(home, { agent: bot.agent }).catch((error: unknown) => {
      console.warn('[bots] could not link restored skills', error)
    })
    await runtime.parts.bots.records.endFirstRun(bot.id)
    const current = runtime.parts.bots.records.list().find((entry) => entry.id === bot.id) ?? bot
    if (definition.projects?.length) {
      await relinkBotProjectSkills(runtime, current).catch((error: unknown) => {
        console.warn('[bots] could not link restored project skills', error)
      })
    }
    return {
      bot: current,
      projects: botLinkedProjectViews(runtime, current),
      restored: {
        skills: skillNames,
        memory: definition.memory.map((note) => note.topic)
      }
    }
  } catch (error) {
    await runtime.parts.bots.records
      .delete({ botId: bot.id, deleteFolder: true })
      .catch(() => undefined)
    throw error
  }
}
