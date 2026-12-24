import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

export const ROOT_AGENTS_MAX_BYTES = 1600
export const AGENTS_FILE_MAX_BYTES = 4500
export const SKILL_FILE_MAX_BYTES = 4600
export const SKILL_DESCRIPTION_MAX_CHARS = 1000

const IGNORED_DIRECTORIES = new Set(['.git', 'node_modules', 'out', 'dist', 'build', 'coverage'])

function normalizeText(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function normalizedBytes(text) {
  return Buffer.byteLength(normalizeText(text), 'utf8')
}

function walk(root, visit) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.github') {
      continue
    }
    const absolute = path.join(root, entry.name)
    if (entry.isDirectory()) {
      if (!IGNORED_DIRECTORIES.has(entry.name)) {
        walk(absolute, visit)
      }
    } else if (entry.isFile()) {
      visit(absolute)
    }
  }
}

/** Parse just the skill frontmatter subset this repo authors: scalar name plus block or inline description. */
export function parseSkillFrontmatter(markdown, sourcePath = 'SKILL.md') {
  const normalized = normalizeText(markdown)
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized)
  if (!match) {
    throw new Error(`${sourcePath}: missing YAML frontmatter`)
  }
  const lines = match[1].split('\n')
  let name = null
  let description = null
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const nameMatch = /^name:[ \t]*(.+?)[ \t]*$/.exec(line)
    if (nameMatch) {
      name = nameMatch[1].replace(/^['"]|['"]$/g, '')
      continue
    }
    const descriptionMatch = /^description:[ \t]*(.*)$/.exec(line)
    if (!descriptionMatch) {
      continue
    }
    const inline = descriptionMatch[1].trim()
    if (inline && !/^[>|][+-]?$/.test(inline)) {
      description = inline.replace(/^['"]|['"]$/g, '')
      continue
    }
    const parts = []
    while (index + 1 < lines.length && (/^[ \t]+/.test(lines[index + 1]) || !lines[index + 1].trim())) {
      index += 1
      const text = lines[index].trim()
      if (text) {
        parts.push(text)
      }
    }
    description = parts.join(' ')
  }
  if (!name) {
    throw new Error(`${sourcePath}: frontmatter is missing name`)
  }
  if (!description) {
    throw new Error(`${sourcePath}: frontmatter is missing description`)
  }
  return {
    name,
    description: description.replace(/\s+/g, ' ').trim(),
    body: normalized.slice(match[0].length)
  }
}

export function validateSkillFile(filePath, markdown, skillName = path.basename(path.dirname(filePath))) {
  const errors = []
  if (normalizedBytes(markdown) > SKILL_FILE_MAX_BYTES) {
    errors.push(
      `${filePath}: skill file is ${normalizedBytes(markdown)} bytes (max ${SKILL_FILE_MAX_BYTES})`
    )
  }
  let frontmatter
  try {
    frontmatter = parseSkillFrontmatter(markdown, filePath)
  } catch (error) {
    return [...errors, error instanceof Error ? error.message : String(error)]
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(frontmatter.name)) {
    errors.push(`${filePath}: skill name must be lowercase kebab-case: ${frontmatter.name}`)
  }
  if (frontmatter.name !== skillName) {
    errors.push(`${filePath}: skill name ${frontmatter.name} must match directory ${skillName}`)
  }
  if (frontmatter.description.length > SKILL_DESCRIPTION_MAX_CHARS) {
    errors.push(
      `${filePath}: description is ${frontmatter.description.length} chars (max ${SKILL_DESCRIPTION_MAX_CHARS})`
    )
  }
  if (!frontmatter.body.trim()) {
    errors.push(`${filePath}: skill body is empty`)
  }
  return errors
}

export function extractBullets(markdown) {
  const bullets = []
  const lines = normalizeText(markdown).split('\n')
  for (let index = 0; index < lines.length; index++) {
    const match = /^\s*(?:[-*]|\d+\.)\s+(.+?)\s*$/.exec(lines[index])
    if (match) {
      bullets.push({ line: index + 1, text: match[1] })
    }
  }
  return bullets
}

function normalizeBulletText(text) {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[.;]+$/g, '')
    .trim()
    .toLowerCase()
}

export function findDuplicateBullets(entries) {
  const groups = new Map()
  for (const entry of entries) {
    for (const bullet of extractBullets(entry.text)) {
      const key = normalizeBulletText(bullet.text)
      if (!key) {
        continue
      }
      const location = `${entry.path}:${bullet.line}`
      const existing = groups.get(key)
      if (existing) {
        existing.push(location)
      } else {
        groups.set(key, [location])
      }
    }
  }
  return [...groups.entries()]
    .filter(([, locations]) => locations.length > 1)
    .map(([text, locations]) => ({ text, locations }))
}

export function extractLocalLinks(markdown) {
  const links = []
  const lines = normalizeText(markdown).split('\n')
  for (let index = 0; index < lines.length; index++) {
    const pattern = /\[[^\]]*\]\(([^)]+)\)/g
    let match
    while ((match = pattern.exec(lines[index])) !== null) {
      const target = match[1].trim().replace(/^<|>$/g, '')
      if (!target || /^(?:https?:|mailto:|#)/.test(target)) {
        continue
      }
      links.push({ line: index + 1, target: target.split('#')[0] })
    }
  }
  return links
}

export function checkLocalLinks(filePath, markdown, repoRoot) {
  const errors = []
  for (const link of extractLocalLinks(markdown)) {
    const target = path.resolve(path.dirname(filePath), decodeURIComponent(link.target))
    const relative = path.relative(repoRoot, target)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      errors.push(`${filePath}:${link.line}: local link escapes the repository: ${link.target}`)
      continue
    }
    try {
      statSync(target)
    } catch {
      errors.push(`${filePath}:${link.line}: local link target does not exist: ${link.target}`)
    }
  }
  return errors
}

export function checkAgentGuidance(repoRoot = process.cwd()) {
  const errors = []
  const guidanceEntries = []
  const skillFiles = []
  const config = { root: path.resolve(repoRoot), rootBytes: 0, agentsFiles: 0, skillFiles: 0 }

  const rootAgents = path.join(repoRoot, 'AGENTS.md')
  let rootText = ''
  try {
    rootText = readFileSync(rootAgents, 'utf8')
  } catch {
    errors.push('AGENTS.md: missing root agent guidance')
  }
  if (rootText) {
    config.rootBytes = normalizedBytes(rootText)
    if (config.rootBytes > ROOT_AGENTS_MAX_BYTES) {
      errors.push(
        `AGENTS.md: root guidance is ${config.rootBytes} bytes (max ${ROOT_AGENTS_MAX_BYTES}); move domain detail beside the code`
      )
    }
    guidanceEntries.push({ path: 'AGENTS.md', text: rootText })
    errors.push(...checkLocalLinks(rootAgents, rootText, repoRoot))
  }

  walk(repoRoot, (absolute) => {
    const relative = path.relative(repoRoot, absolute).split(path.sep).join('/')
    if (path.basename(absolute) === 'AGENTS.md' && relative !== 'AGENTS.md') {
      const text = readFileSync(absolute, 'utf8')
      config.agentsFiles += 1
      const bytes = normalizedBytes(text)
      if (bytes > AGENTS_FILE_MAX_BYTES) {
        errors.push(
          `${relative}: guidance is ${bytes} bytes (max ${AGENTS_FILE_MAX_BYTES}); keep only local invariants`
        )
      }
      guidanceEntries.push({ path: relative, text })
      errors.push(...checkLocalLinks(absolute, text, repoRoot))
    }
    const isSkillFile =
      /^skills\/[^/]+\/SKILL\.md$/.test(relative) ||
      /^resources\/native-chat-visuals\/skills\/[^/]+\/SKILL\.md$/.test(relative)
    if (isSkillFile) {
      const text = readFileSync(absolute, 'utf8')
      config.skillFiles += 1
      skillFiles.push(relative)
      errors.push(...validateSkillFile(relative, text))
    }
  })

  for (const duplicate of findDuplicateBullets(guidanceEntries)) {
    errors.push(`duplicate guidance bullet: ${duplicate.locations.join(', ')} — "${duplicate.text}"`)
  }

  return { errors, config, skillFiles: skillFiles.sort() }
}

function main() {
  const result = checkAgentGuidance(process.cwd())
  if (result.errors.length > 0) {
    console.error(result.errors.join('\n'))
    process.exitCode = 1
    return
  }
  console.log(
    `Agent guidance OK: root ${result.config.rootBytes}/${ROOT_AGENTS_MAX_BYTES} bytes, ` +
      `${result.config.agentsFiles} nested AGENTS.md, ${result.config.skillFiles} skill files`
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  main()
}
