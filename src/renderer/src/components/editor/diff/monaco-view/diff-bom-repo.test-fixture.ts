import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { GitDiffTextResult } from '../../../../../../shared/git/diff/git-diff-compare-types'

export const BOM = '\uFEFF'

/** Each file is committed as `committed`, then changed in the working tree to `changed`. */
export const DIFF_BOM_FILES = [
  { name: 'bom.ps1', committed: `${BOM}alpha\nbeta\n`, changed: `${BOM}alpha\nBETA\n` },
  {
    name: 'bom-crlf.ps1',
    committed: `${BOM}alpha\r\nbeta\r\n`,
    changed: `${BOM}alpha\r\nBETA\r\n`
  },
  { name: 'plain.ps1', committed: 'alpha\nbeta\n', changed: 'alpha\nBETA\n' },
  { name: 'crlf.ps1', committed: 'alpha\r\nbeta\r\n', changed: 'alpha\r\nBETA\r\n' }
]

export function createDiffBomRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'orca-diff-bom-'))
  const git = (args: string[]): void => {
    execFileSync('git', args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.invalid',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.invalid'
      }
    })
  }
  git(['init', '-q', '-b', 'main'])
  for (const { name, committed } of DIFF_BOM_FILES) {
    writeFileSync(join(repo, name), committed)
  }
  git(['add', '.'])
  git(['commit', '-q', '-m', 'init'])
  resetDiffBomFiles(repo)
  return repo
}

export function resetDiffBomFiles(repo: string): void {
  for (const { name, changed } of DIFF_BOM_FILES) {
    writeFileSync(join(repo, name), changed)
  }
}

/** The unstaged diff of one file: the committed text against the working tree text, read as UTF-8 with any BOM kept. */
export function readUnstagedTextDiff(repo: string, name: string): GitDiffTextResult {
  return {
    kind: 'text',
    originalContent: execFileSync('git', ['show', `HEAD:${name}`], { cwd: repo, encoding: 'utf8' }),
    modifiedContent: readFileSync(join(repo, name), 'utf8'),
    originalIsBinary: false,
    modifiedIsBinary: false
  }
}

/** Mounted diff editors also paint an overview ruler, so every canvas call but measureText is a no-op. Undo with vi.restoreAllMocks(). */
export function stubDiffEditorCanvas(): void {
  const members: Record<string, unknown> = {
    measureText: (text: string) => ({ width: text.length * 7 })
  }
  const context = new Proxy(members, { get: (target, key: string) => target[key] ?? (() => {}) })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Monaco only measures text and draws on this canvas.
    context as unknown as CanvasRenderingContext2D
  )
}

export const hexOf = (text: string): string => Buffer.from(text, 'utf8').toString('hex')
