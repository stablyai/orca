import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { literalPathspec } from '../source-control/git-pathspec'
import { gitExecFileAsync } from './git-exec-file'
import { gitStreamStdout } from './git-stream-stdout'

describe('Git runner pathspec mode', () => {
  let repo = ''

  beforeAll(async () => {
    repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-pathspec-env-')))
    await fs.mkdir(path.join(repo, 'pages'))
    // `pages/[id].tsx` as a glob also matches these single-character siblings.
    for (const name of ['[id].tsx', 'i.tsx', 'd.tsx']) {
      await fs.writeFile(path.join(repo, 'pages', name), 'base\n')
    }
    execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' })
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await fs.rm(repo, { recursive: true, force: true })
  })

  it('matches a :(literal) bracketed path when Orca inherits GIT_LITERAL_PATHSPECS=1', async () => {
    vi.stubEnv('GIT_LITERAL_PATHSPECS', '1')
    const pathspec = literalPathspec('pages/[id].tsx', repo, {})

    const { stdout } = await gitExecFileAsync(['ls-files', '--', pathspec], { cwd: repo })
    expect(stdout.split('\n').filter(Boolean)).toEqual(['pages/[id].tsx'])

    let streamed = ''
    await gitStreamStdout(['ls-files', '--', pathspec], {
      cwd: repo,
      onStdout: (chunk) => {
        streamed += chunk
      }
    })
    expect(streamed.split('\n').filter(Boolean)).toEqual(['pages/[id].tsx'])
  })
})
