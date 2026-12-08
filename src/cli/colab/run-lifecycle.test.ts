import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withColab, type Colab } from '../../shared/colab/colab-client'
import { listRuns, readResult, readRun, saveRun } from '../../shared/colab/history'
import { finishRun, startRun } from './run'

vi.mock('../../shared/colab/colab-client', () => ({ withColab: vi.fn() }))
let root: string
let base: string
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'orca-colab-lifecycle-'))
  base = path.join(root, 'state')
})
afterEach(async () => {
  vi.resetAllMocks()
  await rm(root, { recursive: true, force: true })
})

it('coordinates concurrent stop requests with the training owner and releases the VM once', async () => {
  const training = Promise.withResolvers<void>()
  let releases = 0
  const provider: Colab = async ([command], options) => {
    if (command === 'exec') {
      training.resolve()
      const signal = options!.signal!
      signal.throwIfAborted()
      await new Promise<void>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    }
    if (command === 'stop') {
      releases++
    }
    return ''
  }
  vi.mocked(withColab).mockImplementation((_credentials, _config, execute) =>
    execute(provider, 'lab@example.test')
  )
  await writeFile(path.join(root, 'train.py'), '')
  const running = startRun(
    base,
    'fixture',
    {
      root,
      scripts: ['train.py'],
      uploads: [],
      outputs: [],
      gpu: ''
    },
    async () => true
  )
  await training.promise
  const [run] = await listRuns(base, root)
  await expect(finishRun(base, run.id, true)).rejects.toMatchObject({ code: 'ELOCKED' })
  await Promise.all([finishRun(base, run.id, false), finishRun(base, run.id, false), running])
  expect((await readRun(base, run.id)).phase).toBe('stopped')
  expect(releases).toBe(1)
  await expect(finishRun(base, run.id, false)).resolves.toBeUndefined()
})

it('returns the saved metric if release races with a live read and preserves unrelated provider failures', async () => {
  const id = randomUUID()
  const run = {
    id,
    workspace: root,
    phase: 'interrupted' as const,
    startedAt: '',
    updatedAt: '',
    email: 'lab@example.test',
    hardware: 'T4',
    scripts: ['train.py'],
    outputs: ['metrics.json'],
    artifacts: {}
  }
  const dir = path.join(base, id)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'run.json'), JSON.stringify({ credentials: 'fixture' }))
  await saveRun(base, run)
  const pending = Promise.withResolvers<void>()
  const download = Promise.withResolvers<string>()
  vi.mocked(withColab).mockImplementation((_credentials, _config, execute) =>
    execute(async () => {
      pending.resolve()
      return download.promise
    }, run.email)
  )
  const reading = readResult(base, id, 'metrics.json', root)
  await pending.promise
  await writeFile(path.join(root, 'metrics.json'), '{"epoch":7}')
  await saveRun(base, { ...run, phase: 'completed', artifacts: { 'metrics.json': 'metrics.json' } })
  await rm(dir, { recursive: true })
  download.reject(new Error('VM already released'))
  expect(await reading).toEqual({ file: 'metrics.json', source: 'workspace', value: { epoch: 7 } })
  await saveRun(base, run)
  await mkdir(dir)
  await writeFile(path.join(dir, 'run.json'), '{}')
  await expect(readResult(base, id, 'metrics.json', root)).rejects.toThrow('VM already released')
})
