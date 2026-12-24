import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkAgentGuidance,
  findDuplicateBullets,
  parseSkillFrontmatter,
  validateSkillFile
} from './check-agent-guidance.mjs'

describe('agent guidance contract', () => {
  const roots = []
  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  function repo() {
    const root = mkdtempSync(path.join(tmpdir(), 'orca-guidance-'))
    roots.push(root)
    return root
  }

  function write(root, relative, content) {
    const file = path.join(root, relative)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, content)
  }

  it('parses block and inline skill descriptions', () => {
    const block = parseSkillFrontmatter(
      '---\nname: demo\ndescription: >-\n  First line\n  second line.\n---\n\n# Demo\n'
    )
    expect(block).toMatchObject({ name: 'demo', description: 'First line second line.' })
    expect(parseSkillFrontmatter('---\nname: demo\ndescription: Plain text\n---\nBody').description).toBe(
      'Plain text'
    )
  })

  it('rejects duplicate guidance bullets, broken links, oversized root and bad skills', () => {
    const root = repo()
    write(
      root,
      'AGENTS.md',
      '- Run checks before pushing.\n- Run checks before pushing.\n- See [missing](docs/missing.md).\n'
    )
    write(root, 'skills/demo/SKILL.md', '---\nname: other\ndescription: Short\n---\n\n# Demo\n')
    write(root, 'skills/no-frontmatter/SKILL.md', '# No frontmatter\n')
    const result = checkAgentGuidance(root)
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('duplicate guidance bullet'),
        expect.stringContaining('local link target does not exist'),
        expect.stringContaining('must match directory demo')
      ])
    )
    expect(result.errors.some((error) => error.includes('no-frontmatter'))).toBe(true)
  })

  it('accepts a concise root, local link, nested guidance and valid skill', () => {
    const root = repo()
    write(root, 'AGENTS.md', '- Run checks before pushing.\n- Read [guide](docs/guide.md).\n')
    write(root, 'docs/guide.md', '# Guide\n')
    write(root, 'src/AGENTS.md', '- Keep local invariants beside the code.\n')
    write(
      root,
      'skills/demo/SKILL.md',
      '---\nname: demo\ndescription: >-\n  Use this skill for demo work.\n---\n\n# Demo\n'
    )
    expect(checkAgentGuidance(root)).toMatchObject({ errors: [], config: { agentsFiles: 1, skillFiles: 1 } })
  })

  it('rejects oversized skill descriptions and bodies', () => {
    const description = 'x'.repeat(1001)
    const long = `---\nname: demo\ndescription: ${description}\n---\n\n${'body '.repeat(1000)}`
    expect(validateSkillFile('skills/demo/SKILL.md', long)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('skill file is'),
        expect.stringContaining('description is 1001 chars')
      ])
    )
  })

  it('flags duplicate bullets across guidance files', () => {
    const duplicates = findDuplicateBullets([
      { path: 'AGENTS.md', text: '- Never steal focus.' },
      { path: 'tests/AGENTS.md', text: '- never   steal focus\n' }
    ])
    expect(duplicates).toHaveLength(1)
    expect(duplicates[0].locations).toEqual(['AGENTS.md:1', 'tests/AGENTS.md:1'])
  })
})
