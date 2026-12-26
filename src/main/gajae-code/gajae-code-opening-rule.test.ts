import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withAcpSessionOpen } from '../acp/launch/acp-instructions'
import { acpInstructionsWithVisuals } from '../acp/launch/acp-visuals-instructions'
import { GAJAE_CODE_LAUNCH_SPEC } from './gajae-code-acp-launch-spec'
import { placeGajaeCodeOpeningRule } from './gajae-code-opening-rule'

let stuckRule: string | null = null
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      if (stuckRule !== null && String(args[0]) === stuckRule) {
        throw Object.assign(new Error(`EBUSY: resource busy or locked, rm '${stuckRule}'`), {
          code: 'EBUSY'
        })
      }
      return actual.rm(...args)
    }
  }
})

// A user's file may hold Orca's old marker text as an example.
const USER = Buffer.from('# 규칙\r\n<!-- orca:begin -->\nexample\n<!-- orca:end -->\nno newline')

let cwd: string
let rules: string
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'gjc-rule-'))
  rules = join(cwd, '.gjc', 'rules')
})
afterEach(() => {
  stuckRule = null
  return rm(cwd, { recursive: true, force: true })
})

const placed = async (): Promise<string[]> => {
  const names = await readdir(rules).catch(() => [])
  return Promise.all(names.map((name) => readFile(join(rules, name), 'utf8')))
}

describe('placeGajaeCodeOpeningRule', () => {
  it("never touches the user's AGENTS.md and leaves the folder as it was", async () => {
    const file = join(cwd, '.gjc', 'AGENTS.md')
    await mkdir(join(cwd, '.gjc'))
    await writeFile(file, USER)
    await chmod(file, 0o640)
    const { mode } = await stat(file)
    for (const text of ['Be brief.', '']) {
      const undo = await placeGajaeCodeOpeningRule(cwd, text)
      expect((await placed()).every((rule) => rule.includes('Be brief.'))).toBe(true)
      expect((await placed()).length > 0).toBe(text !== '')
      expect((await readFile(file)).equals(USER)).toBe(true)
      await undo()
      expect((await readFile(file)).equals(USER)).toBe(true)
      expect((await stat(file)).mode).toBe(mode)
      expect(await readdir(join(cwd, '.gjc'))).toEqual(['AGENTS.md'])
    }
  })

  it('opens in one folder take turns, so no chat reads the rule of another', async () => {
    const undo = await placeGajaeCodeOpeningRule(cwd, 'first')
    const seen = new Map<string, string[]>()
    const later = ['', 'third'].map(async (text) => {
      const undoLater = await placeGajaeCodeOpeningRule(cwd, text)
      seen.set(text, await placed())
      await undoLater()
    })
    // Another folder's open runs the same steps to the end while these two wait.
    const elsewhere = await mkdtemp(join(tmpdir(), 'gjc-rule-'))
    await (
      await placeGajaeCodeOpeningRule(elsewhere, 'other')
    )()
    await rm(elsewhere, { recursive: true })
    expect(seen.size).toBe(0)
    await undo()
    await Promise.all(later)
    expect(seen.get('')).toEqual([])
    expect(seen.get('third')?.every((rule) => rule.includes('third'))).toBe(true)
  })

  it('refuses another open while an unchanged temporary rule cannot be removed', async () => {
    vi.resetModules()
    const crashed = await import('./gajae-code-opening-rule')
    await crashed.placeGajaeCodeOpeningRule(cwd, 'stale')
    expect((await placed()).every((rule) => rule.includes('stale'))).toBe(true)
    await chmod(rules, 0o500)
    try {
      await expect(placeGajaeCodeOpeningRule(cwd, '')).rejects.toThrow(/temporary rule/)
    } finally {
      await chmod(rules, 0o700)
    }
  })

  it("removes a crashed open's rule, but keeps one the user edited", async () => {
    vi.resetModules()
    const crashed = await import('./gajae-code-opening-rule')
    await crashed.placeGajaeCodeOpeningRule(cwd, 'stale')
    const [edited] = await readdir(rules)
    await writeFile(join(rules, edited!), 'mine')
    await (
      await placeGajaeCodeOpeningRule(cwd, '')
    )()
    expect(await placed()).toEqual(['mine'])
  })

  it('refuses the visuals path for a Gajae Code chat without instructions while a leftover rule stays', async () => {
    vi.resetModules()
    const crashed = await import('./gajae-code-opening-rule')
    await crashed.placeGajaeCodeOpeningRule(cwd, 'stale')
    const [leftover] = await readdir(rules)
    stuckRule = join(rules, leftover!)
    const warn = vi.fn()
    const { launch } = await acpInstructionsWithVisuals(
      GAJAE_CODE_LAUNCH_SPEC,
      { dataDirectory: join(cwd, 'data'), logger: { warn, error: () => undefined } },
      { sessionId: 's1', text: null, env: {}, cwd, version: null },
      {
        folder: join(cwd, 'visuals'),
        skill: { pluginDir: join(cwd, 'plugin'), skillsRoot: join(cwd, 'skills') }
      }
    )
    expect(launch?.aroundSessionOpen).toBeDefined()
    const open = vi.fn(async () => 'opened')
    await expect(withAcpSessionOpen(launch!, cwd, open)).rejects.toThrow(
      /temporary rule .* could not be removed/
    )
    expect(open).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('opens the visuals path for a Gajae Code chat without instructions when placing its rule otherwise fails', async () => {
    await mkdir(join(cwd, '.gjc'))
    await writeFile(rules, 'not a folder')
    const warn = vi.fn()
    const { launch } = await acpInstructionsWithVisuals(
      GAJAE_CODE_LAUNCH_SPEC,
      { dataDirectory: join(cwd, 'data'), logger: { warn, error: () => undefined } },
      { sessionId: 's2', text: null, env: {}, cwd, version: null },
      {
        folder: join(cwd, 'visuals'),
        skill: { pluginDir: join(cwd, 'plugin'), skillsRoot: join(cwd, 'skills') }
      }
    )
    expect(launch?.aroundSessionOpen).toBeDefined()
    const open = vi.fn(async () => 'opened')
    await expect(withAcpSessionOpen(launch!, cwd, open)).resolves.toBe('opened')
    expect(open).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('cannot place the visuals instructions'),
      expect.objectContaining({ sessionId: 's2' })
    )
  })
})
