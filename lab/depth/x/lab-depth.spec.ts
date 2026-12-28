// LAB: many long terminals, reopened with the app before and after the change
import { test } from '@stablyai/playwright-test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { attachRepoAndOpenTerminal, createRestartSession } from '../desktop/electron-fixtures/orca-restart'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'
import { discoverActivePtyId } from './input/terminal-active-pane'
import { execInTerminal, waitForActiveTerminalManager } from './layout/terminal-pane-operations'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'

const N = 12
const ORDER = 'before same next next same before same next before before next same next before same same before next'.split(' ')
const use = (v: string) => { for (const d of ['main', 'preload', 'renderer']) fs.cpSync(path.join(`out-${v === 'same' ? 'before' : v}`, d), path.join('out', d), { recursive: true, force: true }) }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// oxlint-disable-next-line no-empty-pattern
test('depth', async ({}, info) => {
  test.setTimeout(60 * 60_000)
  const repo = createSeededTestRepo({ publishPath: false })
  const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lab-rows-')), 'rows.cjs')
  fs.writeFileSync(script, `let s='';for(let i=1;i<=8000;i++)s+='T'+process.argv[2]+' row '+i+';\\r\\n';process.stdout.write(s)`)
  const session = createRestartSession(info)
  const out: unknown[] = []
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  const rows = (page: any, tabId: string, k: number) =>
    page.evaluate(([tabId, k]: [string, number]) => {
      const b = (window as any).__paneManagers?.get(tabId)?.getPanes?.()[0]?.terminal?.buffer.active
      const seen = new Set<string>(); let last = false
      for (let i = 0; b && i < b.length; i++) for (const m of (b.getLine(i)?.translateToString(true) ?? '').matchAll(new RegExp(`T${k} row (\\d+);`, 'g'))) { seen.add(m[1]); if (m[1] === '8000') last = true }
      return { n: seen.size, last }
    }, [tabId, k])
  const wait = async (what: string, f: () => Promise<any>, ms = 60_000) => { const t = Date.now(); for (;;) { const v = await f().catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error(`timed out: ${what}`); await sleep(20) } }
  const tabs: string[] = []
  const count = async (page: any) => {
    const o: number[] = []
    for (let k = 0; k < N; k++) {
      await page.evaluate((id: string) => (window as any).__store.getState().setActiveTab(id), tabs[k])
      o.push(await wait(`terminal ${k}`, async () => { const r = await rows(page, tabs[k], k); return r.last ? r.n : 0 }).catch(() => -1))
      await sleep(300)
    }
    return o
  }
  try {
    use('before')
    const first = await session.launch(); app = first.app
    const { page } = first
    await waitForSessionReady(page); const worktree = await attachRepoAndOpenTerminal(page, repo); await waitForActiveWorktree(page); await ensureTerminalVisible(page, 30_000)
    for (let k = 0; k < N; k++) {
      if (k) await page.evaluate((w) => { const s = (window as any).__store.getState(); s.setActiveTab(s.createTab(w).id) }, worktree)
      await sleep(1500); await waitForActiveTerminalManager(page)
      tabs.push(await page.evaluate(() => (window as any).__store.getState().activeTabId))
      const pty = await discoverActivePtyId(page); await sleep(1500)
      await execInTerminal(page, pty, `node "${script}" ${k}`)
      await wait(`rows of ${k}`, async () => (await rows(page, tabs[k], k)).last)
    }
    const start = await count(page); console.log('LAB start', JSON.stringify(start))
    for (const [i, v] of ORDER.entries()) {
      await sleep(8000); await session.close(app!); app = undefined
      use(v)
      let log = ''; const at = Date.now()
      const next = await session.launch({ onStderr: (s) => { log += s } }); app = next.app
      next.app.process().stdout?.on('data', (b: Buffer) => { log += b })
      let firstMs = -1
      await wait('first text', async () => { const id = await next.page.evaluate(() => (window as any).__store?.getState().activeTabId); const k = tabs.indexOf(id); return k >= 0 && (await rows(next.page, id, k)).last }).then(() => { firstMs = Date.now() - at })
      await sleep(5000)
      const n = await count(next.page)
      const r = { i, v, firstMs, short: n.filter((x) => x < 4900).length, lines: n, overlay: [...log.matchAll(/\[overlay\] (attach|read) (\S+) asked (\d+) done \+(\d+) deep (\w+)/g)].map((m) => `${+m[3] - at}:${m[1][0]}${m[2].slice(-3)}+${m[4]}${m[5] === 'true' ? '' : 'SHORT'}`).join(' '), logLines: log.split('\n').length, daemon: [...new Set(log.match(/\[daemon[^\n]{0,120}/g) ?? [])].slice(0, 4) }
      out.push(r); console.log('LAB reopen', process.platform, JSON.stringify(r))
    }
  } finally {
    fs.writeFileSync('lab-depth.json', JSON.stringify(out)); await session.dispose(app)
  }
})
