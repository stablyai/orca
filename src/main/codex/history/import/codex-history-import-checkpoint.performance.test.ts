import {
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import type * as Fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { importCodexHistory } from './codex-history-import'

const fault = vi.hoisted(() => ({ ledger: '', checkpointBeforeFailure: '' }))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof Fs>()
  let patches = 0
  return {
    ...fs,
    // Exercise the same file contents on filesystems without reflink support.
    copyFile: (...args: Parameters<typeof fs.copyFile>) =>
      args[0] === fault.ledger && args[2] === constants.COPYFILE_FICLONE_FORCE
        ? fs.copyFile(args[0], args[1])
        : fs.copyFile(...args),
    open: async (...args: Parameters<typeof fs.open>) => {
      if (`${fault.ledger}.${process.pid}.tmp` === args[0] && args[1] === 'r+' && ++patches === 2) {
        fault.checkpointBeforeFailure = await fs.readFile(fault.ledger, 'utf8')
        throw Object.assign(new Error('checkpoint patch failed'), { code: 'EIO' })
      }
      return fs.open(...args)
    }
  }
})

let root: string | undefined
afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

// Guards #56843: a failed delta must leave the previous v1 checkpoint and retry synchronously.
it.runIf(process.platform === 'linux')(
  'publishes import deltas atomically without widening the checkpoint window',
  async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-import-ø-')))
    const importHome = join(root, 'source')
    const storeHome = join(root, 'store')
    const ledgerPath = join(root, 'ledger.json')
    fault.ledger = ledgerPath
    const sibling = { identity: '1:2', folders: {}, handled: ['ø'] }
    writeFileSync(ledgerPath, JSON.stringify({ version: 1, sources: { sibling }, recovered: true }))
    const names: string[] = []
    for (let day = 153; day >= 1; day--) {
      const date = new Date(Date.UTC(2025, 0, day)).toISOString().slice(0, 10)
      const folder = join('sessions', ...date.split('-'))
      const name = `rollout-${date}T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51.jsonl`
      names.push(name)
      for (const home of [importHome, storeHome]) {
        mkdirSync(join(home, folder), { recursive: true })
        writeFileSync(join(home, folder, name), 'history\n')
      }
    }
    const result = importCodexHistory({
      importHome,
      storeHome,
      ledgerPath,
      indexPendingDir: join(root, 'index'),
      runId: 'checkpoint',
      isCurrent: () => true,
      waitForLaunches: async () => {},
      publish: (job) => job()
    })
    await expect(result).rejects.toThrow('checkpoint patch failed')
    expect(JSON.parse(fault.checkpointBeforeFailure)).toMatchObject({
      version: 1,
      recovered: true,
      sources: { sibling, [importHome]: { handled: names.slice(0, 100) } }
    })
    expect(JSON.parse(readFileSync(ledgerPath, 'utf8'))).toMatchObject({
      version: 1,
      recovered: true,
      sources: { sibling, [importHome]: { handled: names.slice(0, 150) } }
    })
  }
)
