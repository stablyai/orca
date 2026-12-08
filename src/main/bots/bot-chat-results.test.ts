import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { getDiskBaselineSignature } from '../../shared/file-write/disk-baseline-signature'
import { reconcileBotResults } from './bot-chat-results'

async function fixture(run: (paths: { home: string; root: string; old: string }) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'orca-results-review-'))
  const legacy = join(home, '대화 기록', 'saved-chat')
  try {
    await mkdir(legacy, { recursive: true })
    await run({ home, root: join(home, '결과물.md'), old: join(legacy, '결과물.md') })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

describe('the editable bot results list', () => {
  it('preserves the whole Markdown item and its targets, including surrounding authored content', async () => {
    await fixture(async ({ home, root, old }) => {
      const original = [
        '\uFEFF---',
        'owner: team',
        '---',
        '',
        '# Team results  ',
        '',
        '<!-- Keep this comment and whitespace. -->',
        '',
        '* [Report](./report.md "Peer review") — **approved**; [Data][dataset]',
        '  Keep the release details here.',
        '  * A nested note.',
        '* A user-authored reminder.',
        '',
        '> Do not edit the launch memo.',
        '',
        '[dataset]: <./data file.csv>',
        '',
        ''
      ].join('\r\n')
      await writeFile(root, original)
      await utimes(root, 1_000, 1_000)
      const first = await reconcileBotResults(home)
      expect(first).toBeTruthy()
      expect(await readFile(root, 'utf8')).toBe(original)

      const archived =
        '- **Review passed:** [Slides](deck.md "Approved"); [Numbers][source]\n\n[source]: <data file.csv>\n'
      await writeFile(old, archived)
      await utimes(old, 2_000, 2_000)
      const revision = await reconcileBotResults(home)
      expect(revision).not.toBe(first)
      const merged = await readFile(root, 'utf8')
      const row = merged.split('\r\n').find((line) => line.includes('Review passed'))
      expect(row).toMatch(
        /^- \*\*Review passed:\*\* \[Slides\]\(<file:.*?deck\.md> "Approved"\); \[Numbers\]\(<file:.*?data%20file\.csv>\)$/u
      )
      expect(merged.replace(`${row}\r\n`, '')).toBe(original)
      expect(merged.indexOf('Review passed')).toBeLessThan(merged.indexOf('[Report]'))
      expect(await readFile(old, 'utf8')).toBe(archived)
      expect(await reconcileBotResults(home)).toBe(revision)
      expect(await readFile(root, 'utf8')).toBe(merged)
    })
  })

  it('respects deletions and accepts new legacy registrations without reviving unchanged links', async () => {
    await fixture(async ({ home, root, old }) => {
      const stay = '- [Keep](keep.md)\n'
      const deleteRoot = '- [Remove from shared](remove.md)\n'
      const oldRegistration = '- **Archive** [Remove from archive](old.md)\n'
      await writeFile(root, `# Results\n\n${stay}${deleteRoot}`)
      await writeFile(old, oldRegistration)
      const revision = await reconcileBotResults(home)
      expect(await readFile(root, 'utf8')).toContain('Remove from archive')

      const authored = `# Results\n\nA new paragraph the user wrote.\n\n${stay}`
      await writeFile(root, authored)
      expect(await reconcileBotResults(home)).toBe(revision)
      expect(await readFile(root, 'utf8')).toBe(authored)

      await writeFile(
        old,
        oldRegistration.replace('\n', ' and [New registration](new.md) — approved.\n')
      )
      await utimes(old, 5_000_000_000, 5_000_000_000)
      expect(await reconcileBotResults(home)).not.toBe(revision)
      const merged = await readFile(root, 'utf8')
      expect(merged).not.toMatch(/\[Remove from (?:archive|shared)\]/u)
      expect(merged).toContain('Remove from archive and [New registration]')
      expect(merged.indexOf('[New registration]')).toBeLessThan(merged.indexOf('[Keep]'))

      await writeFile(root, '# Results\n\nThe user removed every result.\n')
      expect(await reconcileBotResults(home)).toBeNull()
      expect(await readFile(root, 'utf8')).toBe('# Results\n\nThe user removed every result.\n')
      await writeFile(root, '# Results\n\n- [A fresh shared registration](remove.md)\n')
      expect(await reconcileBotResults(home)).toBeTruthy()
      expect(await readFile(root, 'utf8')).toContain('A fresh shared registration')
    })
  })

  it('honors removals when upgrading a prior per-link index', async () => {
    await fixture(async ({ home, root, old }) => {
      const priorFile = new URL('prior.md', pathToFileURL(old)).href
      const oldText = `- [Archived](<${priorFile}>)`
      await writeFile(old, '- [Archived](prior.md)\n')
      await writeFile(root, '# Existing\n\nOnly my prose remains.\n')
      await writeFile(
        join(home, '.orca-chat-results.json'),
        JSON.stringify({
          entries: [{ key: priorFile, text: oldText, at: 1 }],
          seen: [
            {
              path: join('대화 기록', 'saved-chat', '결과물.md'),
              entries: [[priorFile, getDiskBaselineSignature(oldText)]]
            }
          ]
        })
      )
      expect(await reconcileBotResults(home)).toBeNull()
      expect(await readFile(root, 'utf8')).toBe('# Existing\n\nOnly my prose remains.\n')
      await writeFile(old, '- [Archived](prior.md)\n- [New](new.md)\n')
      expect(await reconcileBotResults(home)).toBeTruthy()
      const shared = await readFile(root, 'utf8')
      expect(shared).toContain('[New]')
      expect(shared).not.toContain('[Archived]')
    })
  })
})
