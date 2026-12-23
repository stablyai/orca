import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  isInside,
  localFileSystem,
  matchProjectPaths,
  MAX_FILE_BYTES,
  SECRET_FILE
} from './project-files'
import { DEFAULT_PATHS, splitDefinition, type AgentPaths } from './reader'
import { redactSecrets } from '../redaction'

export type DefinitionKind = 'agent' | 'skill'

/** Messages never quote file content, so they are safe to show. */
export class DefinitionError extends Error {}

const DISABLED = '.disabled'
/** A panel text node holds 16 KiB, so a longer file would be saved cut short. */
const MAX_EDIT_BYTES = 16 * 1024
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)$/

type Project = { root: string; paths?: AgentPaths; kind: DefinitionKind }

function patternsFor({ kind, paths = {} }: Project): string[] {
  return kind === 'agent'
    ? (paths.definitions ?? DEFAULT_PATHS.definitions)
    : (paths.skills ?? DEFAULT_PATHS.skills)
}

const hash = (content: string): string => createHash('sha256').update(content).digest('hex')

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false
  )
}

/** Writes follow no links at all: the file must be exactly where its name says. */
async function locate(project: Project, path: string) {
  const patterns = patternsFor(project)
  const matched = await matchProjectPaths(localFileSystem, project.root, [
    ...patterns,
    ...patterns.map((pattern) => `${pattern}${DISABLED}`)
  ])
  const enabled = !path.endsWith(DISABLED)
  const plain = enabled ? path : path.slice(0, -DISABLED.length)
  if (!matched.includes(path) || !/\.md$/i.test(plain) || SECRET_FILE.test(basename(plain))) {
    throw new DefinitionError('That file is not a definition of this project')
  }
  const root = await realpath(project.root)
  const file = join(root, path)
  const info = await lstat(file).catch(() => null)
  if (!info?.isFile() || !isInside(root, file) || (await realpath(file)) !== file) {
    throw new DefinitionError('Linked or missing files cannot be changed here')
  }
  if (info.size > MAX_FILE_BYTES) {
    throw new DefinitionError('This file is too large to change here')
  }
  return { file, enabled }
}

function check(content: string): void {
  if (Buffer.byteLength(content) > MAX_EDIT_BYTES) {
    throw new DefinitionError('This file is too large to edit here')
  }
  if (!splitDefinition(content)) {
    throw new DefinitionError('The frontmatter is not valid YAML')
  }
}

export async function listDisabledDefinitions({
  root,
  paths
}: Omit<Project, 'kind'>): Promise<{ kind: DefinitionKind; path: string; name: string }[]> {
  const found: { kind: DefinitionKind; path: string; name: string }[] = []
  for (const kind of ['agent', 'skill'] as const) {
    const patterns = patternsFor({ root, paths, kind }).map((pattern) => `${pattern}${DISABLED}`)
    for (const path of await matchProjectPaths(localFileSystem, root, patterns)) {
      if (!(await exists(join(root, path)))) {
        continue
      }
      const parts = path.split('/')
      const name =
        kind === 'skill'
          ? (parts.at(-2) ?? path)
          : (parts.at(-1) ?? path).slice(0, -`.md${DISABLED}`.length)
      found.push({ kind, path, name })
    }
  }
  return found
}

export async function openDefinition({
  path,
  ...project
}: Project & { path: string }): Promise<{ content: string; version: string }> {
  const { file } = await locate(project, path)
  const content = await readFile(file, 'utf8')
  // Editing needs the raw text, and secrets never reach a panel.
  if (redactSecrets(content) !== content) {
    throw new DefinitionError('This file seems to hold a secret, so edit it outside Quibo')
  }
  check(content)
  return { content, version: hash(content) }
}

export async function saveDefinition({
  path,
  content,
  version,
  ...project
}: Project & { path: string; content: string; version: string }): Promise<void> {
  const { file } = await locate(project, path)
  check(content)
  if (hash(await readFile(file, 'utf8')) !== version) {
    throw new DefinitionError('The file changed since you opened it. Open it again.')
  }
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, content, { flag: 'wx', mode: (await lstat(file)).mode })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}

export async function createDefinition({
  name,
  content,
  ...project
}: Project & { name: string; content: string }): Promise<{ path: string }> {
  if (!SLUG.test(name) || name.length > 64 || WINDOWS_DEVICE.test(name)) {
    throw new DefinitionError('Use lowercase letters, numbers and single dashes for the name')
  }
  check(content)
  const suffix = project.kind === 'agent' ? '/*.md' : '/*/SKILL.md'
  const pattern = patternsFor(project).find(
    (candidate) => candidate.endsWith(suffix) && !candidate.slice(0, -suffix.length).includes('*')
  )
  if (!pattern) {
    throw new DefinitionError('This project has no folder where Quibo can create one')
  }
  const path = pattern.replace('*', name)
  const segments = path.split('/').filter((segment) => segment !== '.' && segment !== '')
  if (
    path.startsWith('/') ||
    path.startsWith('~') ||
    path.includes('\\') ||
    segments.includes('..')
  ) {
    throw new DefinitionError('The configured folder is outside the project')
  }
  let folder = await realpath(project.root)
  for (const segment of segments.slice(0, -1)) {
    folder = join(folder, segment)
    await mkdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') {
        throw error
      }
    })
    // Checked per level, so a linked parent is refused before anything is made inside it.
    if (!(await lstat(folder)).isDirectory()) {
      throw new DefinitionError('The folder is a link, so nothing was created')
    }
  }
  const file = join(folder, segments.at(-1) ?? '')
  if (await exists(`${file}${DISABLED}`)) {
    throw new DefinitionError('A disabled one already has that name')
  }
  await writeFile(file, content, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'EEXIST' ? new DefinitionError('That name is already used') : error
  })
  return { path: segments.join('/') }
}

/** A renamed file no longer matches what agent tools load. */
export async function setDefinitionEnabled({
  path,
  enabled,
  ...project
}: Project & { path: string; enabled: boolean }): Promise<{ path: string }> {
  const current = await locate(project, path)
  if (current.enabled === enabled) {
    return { path }
  }
  const next = enabled ? path.slice(0, -DISABLED.length) : `${path}${DISABLED}`
  const target = enabled ? current.file.slice(0, -DISABLED.length) : `${current.file}${DISABLED}`
  if (await exists(target)) {
    throw new DefinitionError('A file with the target name already exists')
  }
  await rename(current.file, target)
  return { path: next }
}
