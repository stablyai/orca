import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslSpec } from '../../../wsl/execution/wsl-runner'
import {
  createDistroLinks,
  readDistroLinks,
  removeDistroLinks,
  type DistroLinkAt
} from './git-checkpoint-distro-links'
import type * as PathContainment from './git-checkpoint-path-containment'

vi.mock('./git-checkpoint-path-containment', async (importOriginal) => ({
  ...(await importOriginal<typeof PathContainment>()),
  distroPathOf: (file: string) => ({ distro: 'Ubuntu', linuxPath: file })
}))
// This computer's own shell stands in for the distro's, with the commands in `bin` first.
type Distro = {
  bin: string
  /** Settles a call early, as when wsl.exe is ended while its command goes on in the distro. */
  lostCall: Promise<void> | null
  /** The next command starts only then, long after its wsl.exe ended. */
  lateStart: Promise<void> | null
  ended: Promise<unknown>[]
}
const distro = vi.hoisted((): Distro => ({ bin: '', lostCall: null, lateStart: null, ended: [] }))
const hasProc = existsSync('/proc/self/cmdline')
const run = async ({ script, args = [], input }: WslSpec) => {
  const child = spawn('sh', ['-c', script ?? '', '--', ...args], {
    env: { PATH: `${distro.bin}:${process.env.PATH}` }
  })
  let stdout = ''
  child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text))
  child.stderr.resume()
  child.stdin.end(input)
  const ended = new Promise<number | null>((resolve) => child.on('close', resolve))
  distro.ended.push(ended)
  const lost = distro.lostCall?.then(() => null)
  distro.lostCall = null
  const code = await (lost ? Promise.race([lost, ended]) : ended)
  return { code, stdout, stderr: '', timedOut: code === null }
}
vi.mock('../../../wsl/execution/wsl-runner', () => ({
  runWslProcess: async (spec: WslSpec) => {
    const isProof = spec.script?.includes('/proc/')
    const { lateStart } = distro
    if (lateStart && !isProof) {
      distro.lateStart = null
      distro.ended.push(lateStart.then(() => run(spec)))
      return { code: null, stdout: '', stderr: '', timedOut: true }
    }
    // macOS can't prove that a removal ended; the test that needs the proof is skipped there.
    return !hasProc && isProof ? { code: 0, stdout: '', stderr: '', timedOut: false } : run(spec)
  }
}))

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(distro.ended.splice(0))
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function createLinks(targets: readonly string[], command: string, text: string) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-distro-links-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  distro.bin = path.join(root, 'bin')
  const folder = path.join(root, 'links')
  await Promise.all([mkdir(distro.bin), mkdir(folder)])
  await writeFile(path.join(distro.bin, command), `#!/bin/sh\n${text}\n`, { mode: 0o755 })
  const links = targets.map((target, index): DistroLinkAt => ({
    hostPath: path.join(folder, `link-${index}`),
    link: { target, modified: '1700000000' }
  }))
  await Promise.all(links.map(({ hostPath, link }) => symlink(link.target, hostPath)))
  return { folder, links }
}

const hasGnuTools = spawnSync('sh', ['-c', 'stat -c %Y / && ln --version']).status === 0

// The scripts are for Linux.
describe.skipIf(!hasGnuTools)('many Linux links', () => {
  it('handles long targets after short ones within the limit of BusyBox xargs', async () => {
    const targets = Array.from({ length: 60 }, (_, index) => 'x'.repeat(index < 20 ? 50 : 1000))
    const { folder, links } = await createLinks(
      targets,
      'xargs',
      'exec /usr/bin/xargs -s 30720 "$@"'
    )

    await removeDistroLinks(links, distro.bin)
    expect(await readdir(folder)).toEqual([])
    await createDistroLinks(links)
    const made = await readDistroLinks(links.map(({ hostPath }) => hostPath))
    expect([...made.values()].map((link) => link?.target)).toEqual(targets)
  })

  it.skipIf(!hasProc)(
    'loses no link when the removal goes on after its wsl.exe ended',
    async () => {
      const targets = Array.from({ length: 100 }, () => 'nowhere')
      const { folder, links } = await createLinks(
        targets,
        'rm',
        'sleep 0.05; /bin/rm "$@"; echo >>"${0%/*}/removed"'
      )
      const removed = path.join(distro.bin, 'removed')
      distro.lostCall = vi.waitFor(() => expect(existsSync(removed)).toBe(true), 10_000)

      await expect(removeDistroLinks(links, distro.bin)).rejects.toThrow()
      const left = await readDistroLinks(links.map(({ hostPath }) => hostPath))
      await createDistroLinks(links.filter(({ hostPath }) => !left.get(hostPath)))
      await Promise.all(distro.ended)
      expect(await readdir(folder)).toHaveLength(100)
    }
  )

  it('stops by itself at the deadline', async () => {
    const { folder, links } = await createLinks(
      Array.from({ length: 10 }, () => 'nowhere'),
      'date',
      'echo >>"$0.calls"; [ "$(wc -l <"$0.calls")" -gt 5 ] && echo 2000 || echo 1000'
    )

    await expect(removeDistroLinks(links, distro.bin)).rejects.toThrow()
    expect(await readdir(folder)).toHaveLength(6)
  })

  it('removes nothing when it starts after the rollback did', async () => {
    const { folder, links } = await createLinks(['nowhere', 'nowhere'], 'unused', '')
    const late = Promise.withResolvers<void>()
    distro.lateStart = late.promise

    await expect(removeDistroLinks(links, distro.bin)).rejects.toThrow()
    await readDistroLinks(links.map(({ hostPath }) => hostPath))
    late.resolve()
    await Promise.all(distro.ended)
    expect(await readdir(folder)).toHaveLength(2)
  })
})
