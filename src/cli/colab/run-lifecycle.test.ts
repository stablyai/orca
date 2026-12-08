import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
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
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-colab-lifecycle-')))
  base = path.join(root, 'state')
})
afterEach(async () => {
  vi.resetAllMocks()
  await rm(root, { recursive: true, force: true })
})

it.each([
  { change: 'removal', mutate: (file: string) => rm(file) },
  { change: 'replacement', mutate: (file: string) => writeFile(file, 'other@example.test') }
])(
  'stops through the verified owner after credential $change and releases the VM once',
  async ({ mutate }) => {
    const training = Promise.withResolvers<void>()
    let releases = 0
    const provider: Colab = async (args, options) => {
      if (args[0] === 'exec' && args.includes('-f')) {
        training.resolve()
        const signal = options!.signal!
        signal.throwIfAborted()
        await new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      }
      if (args[0] === 'stop') {
        releases++
      }
      return ''
    }
    const credentials = path.join(root, 'adc.json')
    await writeFile(credentials, 'lab@example.test')
    vi.mocked(withColab).mockImplementation(async (file, _config, execute) =>
      execute(provider, await readFile(file, 'utf8'))
    )
    await writeFile(path.join(root, 'train.py'), '')
    const running = startRun(
      base,
      credentials,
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
    try {
      await mutate(credentials)
      await expect(finishRun(base, run.id, true)).rejects.toMatchObject({ code: 'ELOCKED' })
      await Promise.all([finishRun(base, run.id, false), finishRun(base, run.id, false), running])
      expect((await readRun(base, run.id)).phase).toBe('stopped')
      expect(releases).toBe(1)
      await expect(finishRun(base, run.id, false)).resolves.toBeUndefined()
    } finally {
      await writeFile(path.join(base, run.id, 'stop-requested'), '').catch(() => {})
      await running
    }
  }
)

it('keeps case-distinct remote output contents and lookup keys separate on every filesystem', async () => {
  const contents: Record<string, string> = {
    'content/metrics.json': '{"stage":"training"}',
    'content/Metrics.json': '{"stage":"evaluation"}'
  }
  const provider: Colab = async (args) => {
    if (args[0] === 'download') {
      await writeFile(args[5], contents[args[4]])
    }
    return ''
  }
  vi.mocked(withColab).mockImplementation((_credentials, _config, execute) =>
    execute(provider, 'lab@example.test')
  )
  await writeFile(path.join(root, 'train.py'), '')
  await startRun(
    base,
    'fixture',
    {
      root,
      scripts: ['train.py'],
      uploads: [],
      outputs: ['metrics.json', 'Metrics.json'],
      gpu: ''
    },
    async () => true
  )
  const [run] = await listRuns(base, root)
  expect(run.phase).toBe('completed')
  expect(run.artifacts['metrics.json'].toLowerCase()).not.toBe(
    run.artifacts['Metrics.json'].toLowerCase()
  )
  expect(await readFile(path.join(root, run.artifacts['metrics.json']), 'utf8')).toBe(
    '{"stage":"training"}'
  )
  expect(await readFile(path.join(root, run.artifacts['Metrics.json']), 'utf8')).toBe(
    '{"stage":"evaluation"}'
  )
  expect(await readResult(base, run.id, 'metrics.json', root)).toEqual({
    file: 'metrics.json',
    source: 'workspace',
    value: { stage: 'training' }
  })
  expect(await readResult(base, run.id, 'Metrics.json', root)).toEqual({
    file: 'Metrics.json',
    source: 'workspace',
    value: { stage: 'evaluation' }
  })
})

it('retains failed downloads and requires the original identity for inactive recovery and release', async () => {
  let assigned = false
  let downloadFails = true
  const provider: Colab = async (args) => {
    if (args[0] === 'new') {
      assigned = true
    }
    if (args[0] === 'download') {
      if (downloadFails) {
        throw new Error('Fixture transfer interrupted')
      }
      await writeFile(args[5], '{"epoch":9}')
    }
    if (args[0] === 'stop') {
      assigned = false
    }
    return ''
  }
  const credentials = path.join(root, 'adc.json')
  await writeFile(credentials, 'lab@example.test')
  vi.mocked(withColab).mockImplementation(async (file, _config, execute) =>
    execute(provider, await readFile(file, 'utf8'))
  )
  await writeFile(path.join(root, 'train.py'), '')
  await expect(
    startRun(
      base,
      credentials,
      {
        root,
        scripts: ['train.py'],
        uploads: [],
        outputs: ['metrics.json'],
        gpu: ''
      },
      async () => true
    )
  ).rejects.toThrow('Fixture transfer interrupted')
  const [run] = await listRuns(base, root)
  expect(run.phase).toBe('interrupted')
  expect(assigned).toBe(true)
  await writeFile(credentials, 'other@example.test')
  await expect(finishRun(base, run.id, false)).rejects.toThrow(
    'Restore credentials for lab@example.test'
  )
  await expect(finishRun(base, run.id, true)).rejects.toThrow(
    'Restore credentials for lab@example.test'
  )
  expect(assigned).toBe(true)
  await writeFile(credentials, 'lab@example.test')
  downloadFails = false
  await finishRun(base, run.id, true)
  expect(assigned).toBe(false)
  expect(await readResult(base, run.id, 'metrics.json', root)).toEqual({
    file: 'metrics.json',
    source: 'workspace',
    value: { epoch: 9 }
  })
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
