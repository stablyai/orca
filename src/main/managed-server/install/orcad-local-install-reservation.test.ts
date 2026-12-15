import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnProcess } from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { orcadStandaloneExecutable } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'
import { installOrcadBundle } from './orcad-remote-install'
import { LOCAL_INSTALL_GATE_FILENAME } from './remote-install-local-gate'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<{ open: typeof open }>()
  return { ...fs, open: vi.fn(fs.open) }
})
const { open: realOpen } = await vi.importActual<{ open: typeof open }>('node:fs/promises')

const roots: string[] = []
const version = '0.1.0+111111111111'

afterEach(async () => {
  vi.mocked(open).mockReset()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

async function installWithHeldGate(signal?: AbortSignal) {
  const root = await mkdtemp(join(tmpdir(), 'orca-upload-reservation-'))
  roots.push(root)
  const store = join(root, '.orca-remote')
  const slot = join(store, `orcad-${version}`)
  const source = join(root, 'source')
  const gate = join(store, LOCAL_INSTALL_GATE_FILENAME)
  const target = 'linux-x64-glibc'
  const executable = orcadStandaloneExecutable(target)
  await mkdir(source)
  await writeFile(join(source, executable), 'standalone fixture', { mode: 0o755 })

  const held = Promise.withResolvers<() => Promise<void>>()
  // Interpose after the sweep releases the gate and before the reservation tries to take it.
  vi.mocked(open).mockImplementationOnce(async (path, ...args) => {
    expect(path).toBe(gate)
    const child = spawnProcess({
      program: 'sh',
      args: [
        '-c',
        'exec 9<>"$1"; flock -xn 9 && printf READY && IFS= read -r line',
        'publication-gate-holder',
        gate
      ]
    })
    const closed = once(child, 'close')
    const release = async () => {
      child.stdin.end()
      await closed
    }
    const ready = await Promise.race([once(child.stdout, 'data'), closed])
    if (String(ready[0]) !== 'READY') {
      await release()
      throw new Error('Fixture could not hold the publication gate')
    }
    held.resolve(release)
    return realOpen(path, ...args)
  })
  const install = installOrcadBundle(
    {
      conn: createLocalOrcadHostTransport(),
      host: getRemoteHostPlatform('linux-x64'),
      target,
      localOrcadDir: source,
      nodeRuntimeArchive: () => Promise.reject(new Error('unexpected archive acquisition')),
      skipExecutableChmod: true,
      requiredArtifacts: ['.version', executable],
      signal
    },
    version,
    slot
  )
  const release = await Promise.race([
    held.promise,
    install.then(() => {
      throw new Error('Install completed before the fixture acquired the gate')
    })
  ])
  return { install, release, slot, store }
}

describe.skipIf(process.platform !== 'linux')('local upload reservation', () => {
  it('resumes after another installer holds the gate for longer than 750 ms', async () => {
    const { install, release, slot } = await installWithHeldGate()
    try {
      // ast-grep-ignore: test-no-real-time-wait -- Keep the real shell's flock held past the old 750 ms retry budget.
      await delay(1_250)
    } finally {
      await release()
    }
    await expect(install).resolves.toBe('uploaded')
    expect(await readFile(join(slot, '.version'), 'utf8')).toBe(version)
  })

  it(
    'fails within the reservation deadline when the gate stays held',
    // Exercise the real 30 s reservation deadline and allow time for subprocess cleanup.
    { timeout: 36_000 },
    async () => {
      const controller = new AbortController()
      const { install, release, slot, store } = await installWithHeldGate(controller.signal)
      // Give the 30 s subprocess deadline time to settle and clean up.
      const watchdog = setTimeout(
        () => controller.abort(new Error('Reservation did not time out')),
        32_000
      )
      try {
        await expect(install).rejects.toThrow('Could not lock the local server staging gate')
        await expect(lstat(join(slot, '.install-complete'))).rejects.toMatchObject({
          code: 'ENOENT'
        })
        expect(await readdir(join(store, '.local-uploads'))).toEqual([])
      } finally {
        clearTimeout(watchdog)
        await release()
      }
    }
  )
})
