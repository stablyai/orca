import { readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { materializeCachedRuntimeExecutable } from '../../node-runtime/pinned-runtime-materializer'
import { spawnProcessOnWorkerThread } from '../../worker-thread-child-process/worker-thread-child-process'
import type { ModelManager } from '../model-manager'
import { readAloudEngineDir, type ReadAloudEngine } from './read-aloud-engine'

const WAV_HEADER_BYTES = 44
// Text on stdin and samples on stdout; the voice's files are named relative to its folder.
const ENGINE_ARGS = '--quiet --voice voice.safetensors --text - --output-path -'.split(' ')

type Reading = {
  /** The window that asked. */
  owner: number
  text: string
  engine: ReadAloudEngine
  voiceDir: string
  signal: AbortSignal
  onSamples: (samples: Uint8Array) => void
}

let current: { owner: number; controller: AbortController; ended: Promise<unknown> } | null = null
let deletions = 0

/** Stops the owner's reading, or anyone's. Resolves once its process is gone, so its files can be deleted. */
export async function stopReadAloud(owner?: number): Promise<void> {
  const reading = current
  if (!reading || (owner !== undefined && owner !== reading.owner)) {
    return
  }
  reading.controller.abort()
  await reading.ended
}

/** One reading at a time on this computer. Resolves false when it was stopped or replaced. */
export async function readAloud(reading: Reading): Promise<boolean> {
  // The engine runs in the voice's folder, and Windows can't delete a folder in use.
  if (deletions > 0) {
    throw new Error('The voice is being deleted.')
  }
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, reading.signal])
  const finished = stopReadAloud().then(() => speak({ ...reading, signal }))
  const own = { owner: reading.owner, controller, ended: finished.catch(() => {}) }
  current = own
  try {
    return await finished
  } catch (error) {
    if (signal.aborted) {
      return false
    }
    throw error
  } finally {
    if (current === own) {
      current = null
    }
  }
}

/** Another voice unpacks the engine again when it is read. */
export async function deleteReadAloudVoice(models: ModelManager, modelId: string): Promise<void> {
  deletions += 1
  try {
    await stopReadAloud()
    await models.deleteModel(modelId)
    // Windows can hold the program for a moment after it ends; the voice is already gone.
    await rm(readAloudEngineDir(), { recursive: true, force: true, maxRetries: 5 }).catch(
      (error: unknown) => console.warn('[speech] Could not remove the Read aloud engine:', error)
    )
  } finally {
    deletions -= 1
  }
}

/** Unpacks the program that came with the voice once, and checks its hash on every reading. */
function engineProgram({ engine, voiceDir, signal }: Reading): Promise<string> {
  const { archive, member, executableSha256 } = engine
  return materializeCachedRuntimeExecutable(
    {
      label: 'Pocket TTS',
      url: archive.url,
      archiveSha256: archive.sha256,
      executableSha256,
      member,
      isWindows: process.platform === 'win32',
      cachePath: (attempt) =>
        join(
          readAloudEngineDir(),
          executableSha256,
          `${attempt ? `repair-${attempt}-` : ''}${basename(member)}`
        )
    },
    { signal, fetcher: async () => new Response(await readFile(join(voiceDir, archive.name))) }
  )
}

/** The published config names its weights by hf:// address; with the names of the voice's files it reads offline. */
async function writeLocalConfig(voiceDir: string): Promise<string> {
  const published = await readFile(join(voiceDir, 'config.yaml'), 'utf8')
  const local = published
    .replace(/^weights_path_without_voice_cloning:.*$/m, '')
    .replace(/^weights_path:.*$/m, 'weights_path: model.safetensors')
    .replace(/^( +tokenizer_path:).*$/m, '$1 tokenizer.json')
  // Not in the voice's folder, which on Windows can belong to another account.
  const path = join(readAloudEngineDir(), 'config.yaml')
  await writeFile(path, local)
  return path
}

async function speak(reading: Reading): Promise<boolean> {
  const { text, voiceDir, signal, onSamples } = reading
  const program = await engineProgram(reading)
  const config = await writeLocalConfig(voiceDir)
  signal.throwIfAborted()
  const child = spawnProcessOnWorkerThread({
    program,
    args: ['generate', ...ENGINE_ARGS, '--config', config],
    cwd: voiceDir,
    // One thread speaks about twice as fast as it plays, and leaves cores for the agents.
    env: { RAYON_NUM_THREADS: '1' }
  })
  const stop = (): void => {
    child.kill()
  }
  let stderr = ''
  signal.addEventListener('abort', stop, { once: true })
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.stdout.on('data', wavSamples(onSamples))
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = `${stderr}${chunk.toString()}`.slice(-500)
      })
      // An engine that dies early reports itself through its exit code.
      child.stdin.on('error', () => {})
      child.once('error', reject)
      child.once('close', resolve)
      child.stdin.end(text)
    })
    if (code !== 0) {
      throw new Error(stderr.trim() || `Pocket TTS ended with code ${code}`)
    }
    // A stop can come after the program ended.
    return !signal.aborted
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/** Drops the WAV header, holds back a header's length because the Windows build repeats it at the end, and never splits a sample. */
function wavSamples(onSamples: (samples: Uint8Array) => void): (chunk: Buffer) => void {
  let start = WAV_HEADER_BYTES
  let pending = Buffer.alloc(0)
  return (chunk) => {
    pending = Buffer.concat([pending, chunk])
    const ready = pending.length - WAV_HEADER_BYTES
    const end = ready - (ready % 2)
    if (end > start) {
      onSamples(new Uint8Array(pending.subarray(start, end)))
      pending = pending.subarray(end)
      start = 0
    }
  }
}
