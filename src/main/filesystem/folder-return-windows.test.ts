// Throwaway: a real folder goes away and comes back, on the code of main and of this branch.
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { afterAll, describe, expect, it } from 'vitest'
import { watchForPathAvailability as now } from './path-availability-watch'
import { watchForPathAvailability as before } from './path-availability-watch-before'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'folder-return-')))
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

type Case = { path: string; away: () => void; back: () => void; cleanup?: () => void }

function project(name: string): string {
  const path = join(root, name, 'project')
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'base.txt'), 'x')
  return path
}

const cases: Record<string, (id: string) => Case> = {
  'renamed away and back': (id) => {
    const path = project(id)
    return {
      path,
      away: () => renameSync(path, `${path}-x`),
      back: () => renameSync(`${path}-x`, path)
    }
  },
  'deleted and made again': (id) => {
    const path = project(id)
    return { path, away: () => rmSync(path, { recursive: true }), back: () => mkdirSync(path) }
  },
  'parent folder deleted too': (id) => {
    const path = project(id)
    return {
      path,
      away: () => rmSync(join(root, id), { recursive: true }),
      back: () => mkdirSync(path, { recursive: true })
    }
  },
  'replaced by a file and back': (id) => {
    const path = project(id)
    return {
      path,
      away: () => {
        renameSync(path, `${path}-x`)
        writeFileSync(path, 'file')
      },
      back: () => {
        rmSync(path)
        renameSync(`${path}-x`, path)
      }
    }
  }
}

if (process.platform === 'win32') {
  cases['drive letter out and in'] = (id) => {
    const target = join(root, id)
    mkdirSync(join(target, 'project'), { recursive: true })
    const drive = id.startsWith('main') ? 'R:' : 'S:'
    const attach = (): void => void execFileSync('subst', [drive, target])
    const detach = (): void => void execFileSync('subst', [drive, '/d'])
    attach()
    return {
      path: `${drive}\\project`,
      away: detach,
      back: attach,
      cleanup: () => void (existsSync(`${drive}\\`) && detach())
    }
  }
}

describe.each([
  ['main', before],
  ['branch', now]
])('%s', (version, watchFolder) => {
  it.each(Object.keys(cases))('%s', { timeout: 90_000 }, async (name) => {
    const times: number[] = []
    for (const [round, waitMs] of [2_300, 6_100].entries()) {
      const id = `${version}-${name.replaceAll(' ', '-')}-${round}`
      const { path, away, back, cleanup } = cases[name](id)
      away()
      let seenAt = 0
      const stop = watchFolder(
        path,
        () => {
          seenAt = Date.now()
        },
        (stats) => stats.isDirectory()
      )
      // ast-grep-ignore: test-no-real-time-wait -- throwaway measurement on a real disk
      await pause(waitMs)
      expect(seenAt).toBe(0)
      const backAt = Date.now()
      back()
      while (seenAt === 0 && Date.now() - backAt < 20_000) {
        // ast-grep-ignore: test-no-real-time-wait -- throwaway measurement on a real disk
        await pause(10)
      }
      times.push(seenAt === 0 ? -1 : seenAt - backAt)
      stop()
      cleanup?.()
    }
    writeSync(
      2,
      `\nFOLDER-RETURN ${process.platform} | ${version} | ${name} | ms ${times.join(', ')}\n`
    )
    if (version === 'branch') {
      expect(Math.min(...times)).toBeGreaterThanOrEqual(0)
      expect(Math.max(...times)).toBeLessThan(5_000)
    }
  })
})
