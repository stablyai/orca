import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  autoUpdateInstalledBundledSkills,
  installBundledSkills,
  previewBundledSkillInstall,
  type BundledSkillServiceInput
} from './bundled-skill-installation'
import { BUNDLED_SKILL_SOURCES, type BundledSkillSource } from './bundled-skill-sources'

// A real Orca release: sha256 9aa54d4a… was in Orca's released-digest ledger.
const ORCA_CLI_RELEASE = await readFile(
  fileURLToPath(new URL('./testing/fixtures/orca-cli-release.md', import.meta.url)),
  'utf8'
)
const ORCA_CLI_RELEASE_DIGEST = '9aa54d4af8bb639986a385e3a20952012b66dfeb6519a4729e3964fc185ab2f2'

const KAIRO_CLI = source('kairo-cli')
const homes: string[] = []

function source(name: string): BundledSkillSource {
  const found = BUNDLED_SKILL_SOURCES.find((candidate) => candidate.name === name)
  if (!found) {
    throw new Error(`Missing bundled source: ${name}`)
  }
  return found
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

async function makeHome(): Promise<{ home: string; shared: string }> {
  const home = await mkdtemp(join(tmpdir(), 'kairo-skill-ownership-'))
  homes.push(home)
  return { home, shared: join(home, '.agents', 'skills') }
}

function input(
  home: string,
  sources: readonly BundledSkillSource[] = [KAIRO_CLI]
): BundledSkillServiceInput {
  return {
    destination: { scope: 'global', homeDirectory: home },
    agents: [],
    stateDirectory: join(home, 'state'),
    sources,
    lockTimeoutMs: 500
  }
}

async function writeSkill(
  shared: string,
  name: string,
  text: string,
  extra: Record<string, string> = {}
): Promise<void> {
  const directory = join(shared, name)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'SKILL.md'), text)
  for (const [fileName, body] of Object.entries(extra)) {
    await writeFile(join(directory, fileName), body)
  }
}

async function read(path: string): Promise<string> {
  return readFile(path, 'utf8')
}

function firstOp(plan: Awaited<ReturnType<typeof previewBundledSkillInstall>>) {
  return plan.skills[0]?.ops[0]
}

afterEach(async () => {
  for (const home of homes.splice(0)) {
    await rm(home, { recursive: true, force: true })
  }
})

describe('Kairo bundled skill ownership boundary', () => {
  it('installs Kairo alongside a historical Kairo release without touching it', async () => {
    const { home, shared } = await makeHome()
    await writeSkill(shared, 'orca-cli', ORCA_CLI_RELEASE)
    expect(digest(ORCA_CLI_RELEASE.replace(/\r\n?/gu, '\n'))).toBe(ORCA_CLI_RELEASE_DIGEST)

    const request = input(home)
    const plan = await previewBundledSkillInstall(request)
    expect(plan.skills.map((skill) => skill.name)).toEqual(['kairo-cli'])
    expect(plan.skills[0].ops.map((op) => [op.path, op.kind])).toEqual([
      [join(shared, 'kairo-cli'), 'write']
    ])
    const result = await installBundledSkills(request, plan.planDigest)

    expect(result.skills[0].status).toBe('ran')
    expect(await read(join(shared, 'orca-cli', 'SKILL.md'))).toBe(ORCA_CLI_RELEASE)
    expect(await read(join(shared, 'kairo-cli', 'SKILL.md'))).toBe(KAIRO_CLI.text)
    expect((await readdir(shared)).sort()).toEqual(['kairo-cli', 'orca-cli'])
  })

  it('leaves newer Kairo skills untouched', async () => {
    const { home, shared } = await makeHome()
    const newerOrca = `${ORCA_CLI_RELEASE}\nA newer Kairo-only paragraph.\n`
    await writeSkill(shared, 'orca-cli', newerOrca)

    const request = input(home)
    const plan = await previewBundledSkillInstall(request)
    await installBundledSkills(request, plan.planDigest)

    expect(plan.skills[0].ops.some((op) => op.path.includes('orca-cli'))).toBe(false)
    expect(await read(join(shared, 'orca-cli', 'SKILL.md'))).toBe(newerOrca)
    expect(await read(join(shared, 'kairo-cli', 'SKILL.md'))).toBe(KAIRO_CLI.text)
  })

  it('updates an older Kairo release to the shipped copy', async () => {
    const { home, shared } = await makeHome()
    const olderKairo = KAIRO_CLI.text.replace('\n# ', '\n# Older Kairo release\n\n# ')
    expect(digest(olderKairo)).not.toBe(digest(KAIRO_CLI.text))
    await writeSkill(shared, 'kairo-cli', olderKairo)
    const updateSource: BundledSkillSource = {
      ...KAIRO_CLI,
      releasedDigests: [digest(olderKairo), digest(KAIRO_CLI.text)]
    }

    const request = input(home, [updateSource])
    const plan = await previewBundledSkillInstall(request)
    expect(firstOp(plan)).toMatchObject({ path: join(shared, 'kairo-cli'), kind: 'update' })
    await installBundledSkills(request, plan.planDigest)

    expect(await read(join(shared, 'kairo-cli', 'SKILL.md'))).toBe(KAIRO_CLI.text)
  })

  it('protects a user-edited Kairo skill', async () => {
    const { home, shared } = await makeHome()
    const edited = KAIRO_CLI.text.replace('\n# ', '\n# My local guide\n\n# ')
    await writeSkill(shared, 'kairo-cli', edited)

    const request = input(home)
    const plan = await previewBundledSkillInstall(request)
    expect(firstOp(plan)).toMatchObject({
      path: join(shared, 'kairo-cli'),
      kind: 'leave',
      reason: 'edited',
      replaceable: true
    })
    await installBundledSkills(request, plan.planDigest)

    expect(await read(join(shared, 'kairo-cli', 'SKILL.md'))).toBe(edited)
  })

  it.each([
    ['frontmatter conflict', '---\nname: kairo-cli\ndescription: Someone else\n---\n\nForeign\n'],
    ['unknown content', '---\nname: another-skill\ndescription: Not Kairo\n---\n\nForeign\n']
  ])('never silently claims a conflicting kairo-* directory (%s)', async (_label, text) => {
    const { home, shared } = await makeHome()
    await writeSkill(shared, 'kairo-cli', text, { 'notes.md': 'owned by another tool\n' })

    const request = input(home)
    const plan = await previewBundledSkillInstall(request)
    expect(firstOp(plan)?.kind).toBe('leave')
    expect(firstOp(plan)?.replaceable).toBe(true)
    await installBundledSkills(request, plan.planDigest)

    expect(await read(join(shared, 'kairo-cli', 'SKILL.md'))).toBe(text)
    expect(await read(join(shared, 'kairo-cli', 'notes.md'))).toBe('owned by another tool\n')
    expect(await readdir(join(home, '.agents', '.kairo-skill-backups')).catch(() => [])).toEqual([])
  })

  it('does not auto-claim an unknown kairo-* directory', async () => {
    const { home, shared } = await makeHome()
    const foreign = '---\nname: kairo-cli\ndescription: Another tool\n---\n\nForeign bytes\n'
    await writeSkill(shared, 'kairo-cli', foreign)

    const result = await autoUpdateInstalledBundledSkills({
      ...input(home),
      names: ['kairo-cli']
    })

    expect(result.skills).toEqual([])
    expect(await read(join(shared, 'kairo-cli', 'SKILL.md'))).toBe(foreign)
  })

  it('is idempotent across repeated installations', async () => {
    const { home, shared } = await makeHome()
    const request = input(home)

    const firstPlan = await previewBundledSkillInstall(request)
    await installBundledSkills(request, firstPlan.planDigest)
    const firstBytes = await read(join(shared, 'kairo-cli', 'SKILL.md'))

    const secondPlan = await previewBundledSkillInstall(request)
    expect(secondPlan.skills[0].ops.map((op) => op.kind)).toEqual(['keep'])
    const second = await installBundledSkills(request, secondPlan.planDigest)

    expect(second.skills[0].ops.map((op) => op.status)).toEqual(['done'])
    expect(await read(join(shared, 'kairo-cli', 'SKILL.md'))).toBe(firstBytes)
    expect(await readdir(shared)).toEqual(['kairo-cli'])
  })
})
