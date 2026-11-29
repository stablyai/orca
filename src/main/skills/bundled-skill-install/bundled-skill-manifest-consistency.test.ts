import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { BUNDLED_SKILL_GUIDES } from '../../../cli/skills/bundled-skill-guides'
import { BUNDLED_SKILL_SOURCES } from './bundled-skill-sources'

const REPO_ROOT = new URL('../../../../', import.meta.url)
const CURRENT_MANIFEST = new URL('resources/skills/current-manifest.json', REPO_ROOT)
const RELEASED_DIGESTS = new URL('resources/skills/released-digests.json', REPO_ROOT)

// Representative digests from Orca's retired ledger; none may become a Kairo ownership claim.
const ORCA_RELEASE_DIGESTS: readonly string[] = [
  '06b7c1cc62bcae49e9d3ac18384f94cb58040e2fdc9eabb882fb516a119c4494',
  '0a781637d8c9c1dd9409b8ca6ea7eb8a83add577a1aacfb3b8146e442213be53',
  '0be31d17b3a504165b231b035600df03769d866ad365b72a869f0ba76cfa3d6a',
  '127ee1f765ebd0364b0e6da45157779c7a51ee45975c6c7d8995b968f4519793',
  '9aa54d4af8bb639986a385e3a20952012b66dfeb6519a4729e3964fc185ab2f2'
]

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

async function directories(path: URL): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

async function markdownNames(path: URL): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name.slice(0, -3))
    .sort()
}

describe('generated bundled skill metadata', () => {
  it('ships one Kairo-owned set across sources, guides, stubs, and manifests', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: generated manifest shape is asserted by the generator's serializer.
    const manifest = JSON.parse(await readFile(CURRENT_MANIFEST, 'utf8')) as {
      skills: { name: string; sourcePath: string }[]
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: generated ledger shape is asserted by the generator's serializer.
    const ledger = JSON.parse(await readFile(RELEASED_DIGESTS, 'utf8')) as {
      skills: Record<string, string[]>
    }
    const sourceNames = BUNDLED_SKILL_SOURCES.map((source) => source.name).sort()
    const guideNames = BUNDLED_SKILL_GUIDES.map((guide) => guide.name).sort()
    const manifestNames = manifest.skills.map((skill) => skill.name).sort()

    expect(sourceNames).toEqual(manifestNames)
    expect(sourceNames).toEqual(guideNames)
    expect(Object.keys(ledger.skills).sort()).toEqual(sourceNames)
    expect(sourceNames.every((name) => name.startsWith('kairo-'))).toBe(true)
    expect(await directories(new URL('skills/', REPO_ROOT))).toEqual(sourceNames)
    expect(await markdownNames(new URL('skill-guides/', REPO_ROOT))).toEqual(sourceNames)
    expect(await markdownNames(new URL('skill-stubs/', REPO_ROOT))).toEqual(sourceNames)
  })

  it('keeps frontmatter, aliases, and release digests Kairo-owned', async () => {
    for (const source of BUNDLED_SKILL_SOURCES) {
      expect(source.text.match(/^---\r?\nname:\s*(.+)$/mu)?.[1]?.trim()).toBe(source.name)
      expect(source.aliases).toBeUndefined()
      expect(source.releasedDigests).toContain(sha256(source.text))
      expect(source.releasedDigests.some((digest) => ORCA_RELEASE_DIGESTS.includes(digest))).toBe(
        false
      )
    }
    for (const guide of BUNDLED_SKILL_GUIDES) {
      expect(guide.aliases).toEqual([])
    }
  })

  it('does not retain an Orca-branded bundled skill name in metadata', async () => {
    const manifest = await readFile(CURRENT_MANIFEST, 'utf8')
    const ledger = await readFile(RELEASED_DIGESTS, 'utf8')
    for (const text of [manifest, ledger]) {
      expect(text).not.toContain('"orca-cli"')
      expect(text).not.toContain('"orca-linear"')
      expect(text).not.toContain('"orca-jira"')
      expect(text).not.toContain('"jira-tickets"')
      expect(text).not.toContain('"linear-tickets"')
      expect(text).not.toContain('"orchestration"')
    }
  })
})
