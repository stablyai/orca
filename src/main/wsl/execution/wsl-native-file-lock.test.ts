import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ensureWslNativeFileLock,
  resolveWslNativeFileLockHostBinary,
  type WslLinuxTarget
} from './wsl-native-file-lock'
import type { WslRuntimeCommand } from './wsl-pinned-runtime'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-wsl-file-lock-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

async function writeTemplate(
  root: string,
  layout: 'node' | 'standalone-bun',
  targets: readonly WslLinuxTarget[]
) {
  const rel =
    layout === 'standalone-bun'
      ? 'bin/journal-file-lock'
      : 'node_modules/node-pty/build/Release/journal-file-lock'
  const manifestTargets: Record<string, { files: Record<string, string> }> = {}
  const out = new Map<WslLinuxTarget, { path: string; digest: string }>()
  for (const t of targets) {
    const content = Buffer.from(`elf-${layout}-${t}`)
    const digest = sha256(content)
    const p = join(root, 'targets', t, ...rel.split('/'))
    await mkdir(join(p, '..'), { recursive: true })
    await writeFile(p, content)
    manifestTargets[t] = { files: { [rel]: digest } }
    out.set(t, { path: p, digest })
  }
  const manifest =
    layout === 'standalone-bun'
      ? { schemaVersion: 6, runtime: 'standalone-bun', commonSha256: {}, targets: manifestTargets }
      : { schemaVersion: 5, commonSha256: {}, targets: manifestTargets }
  await writeFile(join(root, 'orcad-template.json'), JSON.stringify(manifest))
  return out
}

async function writePrebuild(root: string, target: WslLinuxTarget, bytes: Buffer) {
  const p = join(root, target, 'journal-file-lock')
  await mkdir(join(p, '..'), { recursive: true })
  await writeFile(p, bytes)
  await writeFile(
    join(root, 'manifest.json'),
    JSON.stringify({ slots: { [target]: { files: { 'journal-file-lock': sha256(bytes) } } } })
  )
  return p
}

describe('resolveWslNativeFileLockHostBinary', () => {
  it.each(['node', 'standalone-bun'] as const)(
    'resolves verified targets from %s template',
    async (layout) => {
      const tpl = await makeTempDir()
      const targets: WslLinuxTarget[] = ['linux-x64-glibc', 'linux-arm64-glibc', 'linux-x64-musl']
      const map = await writeTemplate(tpl, layout, targets)
      const opts = { templateCandidates: [tpl], prebuildsCandidates: [], envOverride: '' }
      for (const t of targets) {
        expect(await resolveWslNativeFileLockHostBinary(t, opts)).toEqual({
          path: map.get(t)!.path,
          sha256: map.get(t)!.digest,
          source: 'orcad-template'
        })
      }
      expect(await resolveWslNativeFileLockHostBinary('linux-arm64-musl', opts)).toBeNull()
    }
  )

  it('fails closed on tampered template binary instead of falling back', async () => {
    const [tpl, pre] = await Promise.all([makeTempDir(), makeTempDir()])
    const map = await writeTemplate(tpl, 'standalone-bun', ['linux-x64-glibc'])
    await writeFile(map.get('linux-x64-glibc')!.path, 'tampered-bytes')
    await writePrebuild(pre, 'linux-x64-glibc', Buffer.from('prebuild-bytes'))
    expect(
      await resolveWslNativeFileLockHostBinary('linux-x64-glibc', {
        templateCandidates: [tpl],
        prebuildsCandidates: [pre],
        envOverride: ''
      })
    ).toBeNull()
  })

  it('supports prebuilds fallback, env override, and fails closed when invalid or absent', async () => {
    const pre = await makeTempDir()
    const bytes = Buffer.from('prebuild-musl')
    const p = await writePrebuild(pre, 'linux-x64-musl', bytes)
    const r = resolveWslNativeFileLockHostBinary
    expect(
      await r('linux-x64-musl', {
        templateCandidates: [],
        prebuildsCandidates: [pre],
        envOverride: ''
      })
    ).toEqual({ path: p, sha256: sha256(bytes), source: 'orcad-prebuilds' })
    expect(
      await r('linux-x64-glibc', {
        templateCandidates: [],
        prebuildsCandidates: [],
        envOverride: p
      })
    ).toEqual({ path: p, sha256: sha256(bytes), source: 'env' })
    expect(
      await r('linux-x64-glibc', {
        templateCandidates: [],
        prebuildsCandidates: [pre],
        envOverride: 'relative/path'
      })
    ).toBeNull()
    if (process.platform !== 'win32') {
      const sym = join(pre, 'sym-lock')
      await symlink(p, sym)
      expect(
        await r('linux-x64-glibc', {
          templateCandidates: [],
          prebuildsCandidates: [],
          envOverride: sym
        })
      ).toBeNull()
    }
    expect(
      await r('linux-x64-glibc', {
        templateCandidates: [],
        prebuildsCandidates: [],
        envOverride: ''
      })
    ).toBeNull()
  })
})

describe('ensureWslNativeFileLock', () => {
  it('stages verified binary privately into guest cache and fails closed when absent', async () => {
    const tpl = await makeTempDir()
    const digest = (await writeTemplate(tpl, 'standalone-bun', ['linux-arm64-glibc'])).get(
      'linux-arm64-glibc'
    )!.digest
    const dest = `/home/tester/.cache/orca/native-tools/journal-file-lock-${digest.slice(0, 16)}/journal-file-lock`
    const run: WslRuntimeCommand = async (spec) => {
      if (spec.program === 'uname') {
        return 'aarch64'
      }
      if (spec.script?.includes('ldd')) {
        return 'ldd (GNU libc) 2.39'
      }
      if (spec.script === 'printf %s "$HOME"') {
        return '/home/tester'
      }
      if (spec.program === 'wslpath') {
        return '/mnt/c/orca/journal-file-lock'
      }
      if (spec.script?.includes('umask 077')) {
        expect(spec.args).toEqual(['/mnt/c/orca/journal-file-lock', dest, digest])
        return 'ok'
      }
      return ''
    }
    expect(
      await ensureWslNativeFileLock(run, {
        templateCandidates: [tpl],
        prebuildsCandidates: [],
        envOverride: ''
      })
    ).toBe(dest)
    expect(
      await ensureWslNativeFileLock(run, {
        templateCandidates: [],
        prebuildsCandidates: [],
        envOverride: ''
      })
    ).toBeNull()
  })
})
