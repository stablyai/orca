import { assertTemporaryGitCensusComplete } from './native-chat-temporary-git-census'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { lstat, readFile, realpath, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { bundledRipgrepCommandAsync } from '../../ripgrep/bundled-ripgrep-path'
import { decodeGitCQuotedPath } from '../../../shared/git/paths/git-cquoted-path.ts'

export async function temporaryGitDependents(
  roots: readonly string[],
  providers: readonly string[],
  currentPaths?: ReadonlyMap<string, string>,
  signal?: AbortSignal
): Promise<Set<string>> {
  const existing: string[] = []
  for (const root of roots) {
    const info = await lstat(root).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (info?.isDirectory() && !info.isSymbolicLink()) {
      existing.push(root)
    } else if (info) {
      throw new Error('Git dependency root is not a plain directory')
    }
  }
  if (!existing.length) {
    throw new Error('Git dependency roots unavailable')
  }
  const scan = await runProcess({
    program: await bundledRipgrepCommandAsync(),
    signal,
    args: [
      '--threads',
      '4',
      '--files',
      '--hidden',
      '--no-ignore',
      '--null',
      '--glob',
      '**/objects/info/alternates',
      '--glob',
      '**/HEAD',
      '--glob',
      '**/.git',
      '--glob',
      '!**/.git/objects/pack',
      '--glob',
      '!**/.git/objects/[0-9a-f][0-9a-f]',
      '--glob',
      '**/worktrees/*/gitdir',
      '--',
      ...existing
    ],
    timeoutMs: 600_000,
    maxOutputBytes: 4 * 1024 * 1024,
    killOnOutputLimit: true,
    terminationBarrier: true
  })
  await assertTemporaryGitCensusComplete(scan, existing)
  const paths = new Set(scan.stdout.split('\0').filter(Boolean))
  for (const path of paths) {
    if (path.endsWith('/HEAD') || path.endsWith('\\HEAD')) {
      const gitDir = dirname(path)
      const objects = join(gitDir, 'objects')
      const info = await lstat(objects).catch((error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return null
        }
        throw error
      })
      if (info) {
        if (gitDir.endsWith('/.git') || gitDir.endsWith('\\.git')) {
          await verifyExcludedObjectLayout(objects)
        }
        const alternates = join(objects, 'info', 'alternates')
        if (
          await lstat(alternates).catch((error: unknown) => {
            if (isDefinitiveAbsence(error)) {
              return null
            }
            throw error
          })
        ) {
          paths.add(alternates)
        }
      }
      paths.delete(path)
    } else if (path.endsWith('/.git') || path.endsWith('\\.git')) {
      const info = await lstat(path).catch((error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return null
        }
        throw error
      })
      if (!info) {
        continue
      }
      if (!info.isFile() || info.size > 64 * 1024) {
        paths.delete(path)
        continue
      }
      const value = (await readFile(path, 'utf8')).trim()
      if (!value.startsWith('gitdir: ')) {
        paths.delete(path)
        continue
      }
      let gitDir = await realpath(resolve(dirname(path), value.slice(8))).catch(
        (error: unknown) => {
          if (isDefinitiveAbsence(error)) {
            return null
          }
          throw error
        }
      )
      if (!gitDir) {
        paths.delete(path)
        continue
      }
      const commonPath = join(gitDir, 'commondir')
      if (
        await lstat(commonPath).catch((error: unknown) => {
          if (isDefinitiveAbsence(error)) {
            return null
          }
          throw error
        })
      ) {
        gitDir = await realpath(resolve(gitDir, (await readFile(commonPath, 'utf8')).trim())).catch(
          (error: unknown) => {
            if (isDefinitiveAbsence(error)) {
              return null
            }
            throw error
          }
        )
        if (!gitDir) {
          paths.delete(path)
          continue
        }
      }
      const alternates = join(gitDir, 'objects', 'info', 'alternates')
      if (
        await lstat(alternates).catch((error: unknown) => {
          if (isDefinitiveAbsence(error)) {
            return null
          }
          throw error
        })
      ) {
        paths.add(alternates)
      }
      paths.delete(path)
    }
  }
  const held = new Set<string>()
  const canonical = new Map<string, string>()
  for (const provider of providers) {
    const current = currentPaths?.get(provider) ?? provider
    canonical.set(provider, await realpath(current).catch(() => resolve(current)))
  }
  for (const path of paths) {
    const info = await lstat(path).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (!info) {
      continue
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) {
      throw new Error('Git dependency metadata cannot be verified')
    }
    if (path.endsWith('gitdir')) {
      const common = resolve(dirname(path), '..', '..')
      if (
        !(await lstat(join(common, 'HEAD')).catch((error: unknown) => {
          if (isDefinitiveAbsence(error)) {
            return null
          }
          throw error
        })) ||
        !(await lstat(join(common, 'objects')).catch((error: unknown) => {
          if (isDefinitiveAbsence(error)) {
            return null
          }
          throw error
        }))
      ) {
        continue
      }
      const marker = (await readFile(path, 'utf8')).replace(/[\r\n]+$/, '')
      const working =
        marker.endsWith('/.git') || marker.endsWith('\\.git')
          ? resolve(dirname(path), marker, '..')
          : null
      const live = working
        ? await lstat(working).then(
            () => true,
            (error: unknown) => {
              if (isDefinitiveAbsence(error)) {
                return false
              }
              throw error
            }
          )
        : true
      const locked = await lstat(join(dirname(path), 'locked')).catch((error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return null
        }
        throw error
      })
      if (live || locked) {
        for (const [provider, current] of canonical) {
          if (isPathInsideOrEqual(current, common)) {
            held.add(provider)
          }
        }
      }
      continue
    }
    const objects = await realpath(resolve(dirname(path), '..'))
    for (const line of (await readFile(path, 'utf8')).split('\n').filter(Boolean)) {
      const decoded = decodeGitCQuotedPath(line)
      if (!decoded || /[\r\n\0\ufffd]/.test(decoded)) {
        throw new Error('Git dependency path cannot be verified')
      }
      const destination = resolve(objects, decoded)
      const target = await realpath(destination).catch((error: unknown) => {
        if (isDefinitiveAbsence(error)) {
          return destination
        }
        throw error
      })
      for (const [provider, expected] of canonical) {
        if (
          (isPathInsideOrEqual(expected, target) || isPathInsideOrEqual(provider, destination)) &&
          !isPathInsideOrEqual(expected, objects)
        ) {
          held.add(provider)
        }
      }
    }
  }
  return held
}

async function verifyExcludedObjectLayout(objects: string): Promise<void> {
  for (const entry of await readdir(objects, { withFileTypes: true })) {
    if (entry.name !== 'pack' && !/^[0-9a-f]{2}$/.test(entry.name)) {
      continue
    }
    const path = join(objects, entry.name)
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw new Error('Excluded Git object directory is not plain')
    }
    for (const child of await readdir(path, { withFileTypes: true })) {
      if (entry.name === 'pack' && child.name === 'multi-pack-index.d' && child.isDirectory()) {
        if (
          (await readdir(join(path, child.name), { withFileTypes: true })).some(
            (item) => !item.isFile()
          )
        ) {
          throw new Error('Unverified nested Git pack metadata')
        }
      } else if (!child.isFile()) {
        throw new Error('Unverified nested data inside Git object storage')
      }
    }
  }
}
