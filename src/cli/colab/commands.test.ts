import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import type { Colab } from '../../shared/colab/colab-client'
import { listRuns, readResult } from '../../shared/colab/history'
import { COLAB_HANDLERS } from './commands'

const fixture = vi.hoisted((): { replies: string[]; remote: string } => ({
  replies: [],
  remote: ''
}))
vi.mock('node:readline/promises', () => ({
  createInterface: () => ({
    question: async () => {
      const reply = fixture.replies.shift()
      if (reply === undefined) {
        throw new Error('Unexpected additional prompt')
      }
      return reply
    },
    close() {}
  })
}))
vi.mock('../../shared/colab/colab-client', () => ({
  withColab: async (
    _credentials: string,
    _config: string,
    execute: (cli: Colab, email: string) => Promise<void>
  ) =>
    execute(async (args, options) => {
      if (args[0] === 'exec' && args.includes('-f')) {
        const { stdout } = await promisify(execFile)(
          process.platform === 'win32' ? 'python' : 'python3',
          [args[args.indexOf('-f') + 1]],
          { cwd: fixture.remote }
        )
        options?.onOutput?.(stdout)
      } else if (args[0] === 'download') {
        await copyFile(
          path.join(fixture.remote, args.at(-2)!.slice('content/'.length)),
          args.at(-1)!
        )
      }
      return ''
    }, 'fixture@example.org')
}))

afterEach(() => vi.unstubAllEnvs())

it('executes the exact prompted filename and keeps spaces in output paths', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-colab-prompts-')))
  const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  try {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
    vi.stubEnv('ORCA_USER_DATA_PATH', path.join(root, 'profile'))
    fixture.remote = path.join(root, 'remote')
    await mkdir(fixture.remote)
    const credentials = path.join(root, ' adc.json')
    await writeFile(credentials, '{}')
    await writeFile(
      path.join(root, ' train.py'),
      `from pathlib import Path\nPath(' metrics.json').write_text('{"selected":"leading space"}')\n`
    )
    await writeFile(
      path.join(root, 'train.py'),
      `from pathlib import Path\nPath(' metrics.json').write_text('{"selected":"wrong file"}')\n`
    )
    fixture.replies = [credentials, ' train.py', '', ' cpu ', '', '', ' metrics.json', '', ' Y ']
    await COLAB_HANDLERS['colab run']({
      cwd: root,
      flags: new Map(),
      json: false,
      get client(): never {
        throw new Error('Colab should not access the Orca runtime client')
      }
    })
    const base = path.join(root, 'profile', 'colab-runs')
    const [run] = await listRuns(base, root)
    expect(run.phase).toBe('completed')
    expect(run.hardware).toBe('CPU')
    expect(run.scripts).toEqual([' train.py'])
    expect(await readFile(path.join(root, run.artifacts[' metrics.json']), 'utf8')).toBe(
      '{"selected":"leading space"}'
    )
    expect(await readResult(base, run.id, ' metrics.json', root)).toEqual({
      file: ' metrics.json',
      source: 'workspace',
      value: { selected: 'leading space' }
    })
    expect(fixture.replies).toEqual([])
  } finally {
    if (tty) {
      Object.defineProperty(process.stdin, 'isTTY', tty)
    } else {
      Reflect.deleteProperty(process.stdin, 'isTTY')
    }
    await rm(root, { recursive: true, force: true })
  }
})
