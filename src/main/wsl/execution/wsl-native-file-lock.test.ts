import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ensureWslNativeFileLock,
  resolveWslNativeFileLockHostBinary,
  type WslLinuxTarget
} from './wsl-native-file-lock'
import type { WslRuntimeCommand } from './wsl-pinned-runtime'

const execFileAsync = promisify(execFile)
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
    const base = { templateCandidates: [], prebuildsCandidates: [], envOverride: '' }
    expect(await r('linux-x64-musl', { ...base, prebuildsCandidates: [pre] })).toEqual({
      path: p,
      sha256: sha256(bytes),
      source: 'orcad-prebuilds'
    })
    expect(await r('linux-x64-glibc', { ...base, envOverride: p })).toEqual({
      path: p,
      sha256: sha256(bytes),
      source: 'env'
    })
    expect(
      await r('linux-x64-glibc', { ...base, prebuildsCandidates: [pre], envOverride: 'relative' })
    ).toBeNull()
    if (process.platform !== 'win32') {
      const sym = join(pre, 'sym-lock')
      await symlink(p, sym)
      expect(await r('linux-x64-glibc', { ...base, envOverride: sym })).toBeNull()
    }
    expect(await r('linux-x64-glibc', base)).toBeNull()
  })
})

describe('ensureWslNativeFileLock', () => {
  it.skipIf(process.platform !== 'linux')(
    'executes real STAGE_SCRIPT under /bin/sh and fails closed on missing/failing verifier, non-regular dest, or symlink cache',
    async () => {
      const [tpl, guestHome, emptyBin, badBin] = await Promise.all(
        Array.from({ length: 4 }, makeTempDir)
      )
      const entry = (await writeTemplate(tpl, 'standalone-bun', ['linux-arm64-glibc'])).get(
        'linux-arm64-glibc'
      )!
      const cacheFor = (d: string) =>
        join(guestHome, `.cache/orca/native-tools/journal-file-lock-${d.slice(0, 16)}`)
      const cacheDir = cacheFor(entry.digest)
      const dest = join(cacheDir, 'journal-file-lock')
      const opts = { templateCandidates: [tpl], prebuildsCandidates: [], envOverride: '' }
      const sysPath = process.env.PATH ?? ''
      let lastStage = { code: 0, stdout: '' }
      const makeRunner =
        (pathEnv: string, srcPath = entry.path): WslRuntimeCommand =>
        async (spec) => {
          if (spec.program) {
            return spec.program === 'uname' ? 'aarch64' : spec.program === 'wslpath' ? srcPath : ''
          }
          if (!spec.script?.includes('umask 077')) {
            return spec.script?.includes('ldd')
              ? 'ldd (GNU libc) 2.39'
              : spec.script === 'printf %s "$HOME"'
                ? guestHome
                : ''
          }
          const res = await execFileAsync(
            '/bin/sh',
            ['-c', spec.script, '_', ...(spec.args ?? [])],
            { env: { PATH: pathEnv, REAL_PATH: sysPath } }
          ).then(
            (r) => ({ code: 0, stdout: r.stdout }),
            (e: { code?: number; stdout?: string }) => ({
              code: typeof e.code === 'number' ? e.code : 1,
              stdout: e.stdout ?? ''
            })
          )
          lastStage = res
          return res.code === 0 ? res.stdout : ''
        }

      // 1. Empty PATH + failing sha256sum (always or call-1-only) -> fail closed, unchanged cache!
      await mkdir(cacheDir, { recursive: true })
      await writeFile(dest, 'bad', { mode: 0o700 })
      expect(await ensureWslNativeFileLock(makeRunner(emptyBin), opts)).toBeNull()
      await writeFile(
        join(badBin, 'sha256sum'),
        `#!/bin/sh\nprintf '%s  %s\\n' '${entry.digest}' "$2"\nexit 1\n`,
        { mode: 0o700 }
      )
      const badPath = `${badBin}:${sysPath}`
      expect(await ensureWslNativeFileLock(makeRunner(badPath), opts)).toBeNull()
      expect(await readFile(dest, 'utf8')).toBe('bad')
      await rm(dest, { force: true })
      expect(await ensureWslNativeFileLock(makeRunner(badPath), opts)).toBeNull()
      expect(await readdir(cacheDir)).toEqual([])
      const [goodSrc, marker] = [join(guestHome, 'good-src'), join(badBin, 'called')]
      const goodDigest = sha256('good')
      const goodDest = join(cacheFor(goodDigest), 'journal-file-lock')
      await Promise.all([
        writeFile(goodSrc, 'good'),
        mkdir(cacheFor(goodDigest), { recursive: true })
      ])
      await writeFile(goodDest, 'bad', { mode: 0o700 })
      await writeFile(
        join(badBin, 'sha256sum'),
        `#!/bin/sh\nif [ ! -e '${marker}' ]; then : > '${marker}'; printf '%s  %s\\n' '${goodDigest}' "$2"; exit 1; fi\nPATH="$REAL_PATH"; command -v sha256sum >/dev/null 2>&1 && exec sha256sum "$@"; exec shasum -a 256 "$@"\n`,
        { mode: 0o700 }
      )
      const goodOpts = { ...opts, envOverride: goodSrc }
      expect(await ensureWslNativeFileLock(makeRunner(badPath, goodSrc), goodOpts)).toBeNull()
      expect(lastStage).toEqual({ code: 1, stdout: '' })
      expect(await readFile(goodDest, 'utf8')).toBe('bad')
      expect(await ensureWslNativeFileLock(makeRunner(badPath, goodSrc), goodOpts)).toBe(goodDest)
      expect(lastStage).toEqual({ code: 0, stdout: 'ok' })
      expect(await readFile(goodDest, 'utf8')).toBe('good')

      // 2. Existing directory or FIFO at dest -> MUST fail closed and stay untouched!
      await mkdir(dest)
      expect(await ensureWslNativeFileLock(makeRunner(sysPath), opts)).toBeNull()
      expect(await readdir(dest)).toEqual([])
      await rm(dest, { recursive: true, force: true })
      await execFileAsync('mkfifo', [dest])
      expect(await ensureWslNativeFileLock(makeRunner(sysPath), opts)).toBeNull()
      expect((await lstat(dest)).isFIFO()).toBe(true)

      // 3. Symlinked cache dir -> MUST fail closed and leave target untouched!
      await rm(cacheDir, { recursive: true, force: true })
      const decoy = await makeTempDir()
      await symlink(decoy, cacheDir)
      expect(await ensureWslNativeFileLock(makeRunner(sysPath), opts)).toBeNull()
      expect(await readdir(decoy)).toEqual([])

      // 4. Valid bytes with working sha256sum -> promotes & verifies cleanly, and cache hit reuses!
      await rm(cacheDir, { force: true })
      expect(await ensureWslNativeFileLock(makeRunner(sysPath), opts)).toBe(dest)
      expect(await readFile(dest, 'utf8')).toBe('elf-standalone-bun-linux-arm64-glibc')
      expect(await ensureWslNativeFileLock(makeRunner(sysPath), opts)).toBe(dest)
      expect(
        await ensureWslNativeFileLock(makeRunner(sysPath), { ...opts, templateCandidates: [] })
      ).toBeNull()
    }
  )
})
