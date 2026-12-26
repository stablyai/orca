// #84324: the real startup merge on a real NTFS folder, with other processes at the old history file. Copied into the app checkout by the job
import { spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, it } from 'vitest'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { closeTestStores, createStore, makeRepo, testState } from '../../../persistence/persistence-test-harness'
import { rekeyWindowsSeparatorWorktreesAtStartup } from '../../../workspaces/catalog/windows-separator-startup'
import { hashWorktreeId } from '../../../pty/history/terminal-history-id'

const oldId = 'repo-1::C:\\Users\\dev\\gitproj', newId = 'repo-1::C:/Users/dev/gitproj'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const say = (s: string) => appendFileSync(join(process.env.QA_OUT!, 'log.txt'), s + '\n')
let root = '', kids: ChildProcess[] = []
const file = (id: string, name = 'bash_history') => join(root, hashWorktreeId(id), name)
const seed = (id: string, text: string, name?: string) => { mkdirSync(join(root, hashWorktreeId(id)), { recursive: true }); writeFileSync(file(id, name), text) }
const lines = (f: string) => existsSync(f) ? readFileSync(f, 'utf8').replace(/\r/g, '').split('\n').map((x) => x.trim()).filter(Boolean) : []
const everywhere = () => readdirSync(root).flatMap((d) => readdirSync(join(root, d)).flatMap((n) => lines(join(root, d, n))))
const tree = () => readdirSync(root).flatMap((d) => readdirSync(join(root, d)).map((n) => `${d === hashWorktreeId(newId) ? 'new' : 'old'}/${n}: ${lines(join(root, d, n)).slice(0, 6).join(',')} (${lines(join(root, d, n)).length})`))
const warned: string[] = []
const kid = (cmd: string, args: string[], verbatim = false) => { const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true, windowsVerbatimArguments: verbatim, env: { ...process.env, F: file(oldId), T: file(newId) } }); kids.push(p); return p }
const ready = (p: ChildProcess) => new Promise<void>((ok, bad) => { p.stdout!.on('data', (d) => String(d).includes('READY') && ok()); p.on('exit', () => bad(new Error('SETUP: the other process ended'))) })
const ended = (p: ChildProcess) => p.exitCode !== null ? Promise.resolve() : new Promise<void>((ok) => p.on('exit', () => ok()))

beforeEach(() => { testState.dir = mkdtempSync(join(tmpdir(), 'qa-history-')); root = join(testState.dir, 'terminal-history'); warned.length = 0; console.warn = (...a: unknown[]) => { warned.push(a.map(String).join(' ').slice(0, 300)) } })
afterEach(async () => { for (const k of kids) k.kill(); kids = []; await closeTestStores(); await sleep(300); rmSync(testState.dir, { recursive: true, force: true, maxRetries: 5 }) })
async function starter() {
  const w = createStore(); w.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj' })); w.setWorktreeMeta(hostWorktreeTarget({ id: oldId, hostId: 'local' }), { displayName: 'm', lastActivityAt: Date.now() }); await w.flushPendingOrThrowAsync(); await closeTestStores()
  const store = createStore(); return () => rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [root])
}
const check = (name: string, ok: boolean, more: unknown) => { say(`VERDICT ${ok ? 'PASS' : 'FAIL'} ${name} | ${JSON.stringify(more)}`) }
const same = (a: string[], b: string[]) => JSON.stringify(a.toSorted()) === JSON.stringify(b.toSorted())

it('normal merge', async () => {
  const start = await starter(); seed(oldId, 'o1\no2\n'); seed(newId, 'n1\n'); await start()
  check('normal merge: old lines in front, nothing left behind', same(everywhere(), ['o1', 'o2', 'n1']) && lines(file(newId)).join() === 'o1,o2,n1', { tree: tree(), warned }); await start(); check('normal merge, next start changes nothing', lines(file(newId)).join() === 'o1,o2,n1', tree())
})
it('leftover', async () => {
  const start = await starter(); seed(oldId, 't1\nt2\n', 'bash_history.merging'); seed(oldId, 'o1\n'); seed(newId, 'n1\n'); await start()
  check('leftover .merging plus a new old file: every line kept once', same(everywhere(), ['t1', 't2', 'o1', 'n1']), { tree: tree(), warned })
})
it('leftover, no new folder', async () => {
  const start = await starter(); seed(oldId, 't1\n', 'bash_history.merging'); seed(oldId, 'o1\n'); await start()
  check('leftover .merging, no folder under the new id yet', same(everywhere(), ['t1', 'o1']), { tree: tree(), warned })
})
it('same first lines', async () => {
  const start = await starter(); seed(oldId, 'ls\n'); seed(newId, 'ls\ncd\n'); await start(); say(`RESULT old history equals the first lines of the new one: ${JSON.stringify(tree())}`)
})
// PowerShell and cmd open without delete sharing, so Windows refuses the rename while they hold the file
const holders: [string, () => ChildProcess][] = [
  ['PowerShell holds it open', () => kid('powershell.exe', ['-NoProfile', '-Command', "$f=[IO.File]::Open($env:F,'Append','Write','ReadWrite');$w=New-Object IO.StreamWriter($f);$w.AutoFlush=$true;$w.WriteLine('p0');'READY';1..60|%{$w.WriteLine(\"p$_\");Start-Sleep -Milliseconds 50};$w.Close()"])],
  ['cmd holds it open', () => kid('cmd.exe', ['/d', '/s', '/c', '"echo READY& (for /l %i in (1,1,6) do @(echo c%i& ping -n 2 127.0.0.1 >nul)) >> "%F%""'], true)],
  // libuv opens with delete sharing: the rename works and the writer goes on in the taken file
  ['a program that shares delete holds it open', () => kid(process.env.QA_NODE!, ['-e', "const fs=require('fs');const h=fs.openSync(process.env.F,'a');fs.writeSync(h,'d0\\n');console.log('READY');let i=0;const t=setInterval(()=>{fs.writeSync(h,'d'+(++i)+'\\n');if(i===300){clearInterval(t);fs.closeSync(h)}},10)"])]
]
for (const [name, open] of holders) for (const withNew of [true, false]) it(`${name} ${withNew}`, async () => {
  const start = await starter(); seed(oldId, 'o1\n'); if (withNew) seed(newId, 'n1\n'); const p = open(); await ready(p); await sleep(700)
  const during: string[] = []; for (let i = 0; i < 3; i++) { await start(); during.push(tree().join(' ; ')); await sleep(400) }
  const w = [...warned]; await ended(p); await start(); const all = everywhere(), want = [...(/Power/.test(name) ? Array.from({ length: 61 }, (_, i) => `p${i}`) : /cmd/.test(name) ? Array.from({ length: 6 }, (_, i) => `c${i + 1}`) : Array.from({ length: 301 }, (_, i) => `d${i}`)), 'o1', ...(withNew ? ['n1'] : [])]
  check(`${name}, ${withNew ? 'both folders' : 'only the old folder'}: no line lost or doubled after the next start`, same(all, want), { lost: want.filter((x) => !all.includes(x)).length, doubled: all.length - new Set(all).size, during, end: tree(), warned: w.slice(0, 2), warnings: w.length })
}, 60000)
// a real shell opens, appends and closes for every line
const loops: [string, string, () => ChildProcess][] = [
  ['Git Bash appends line by line to the old file', 'F', () => kid('C:\\Program Files\\Git\\bin\\bash.exe', ['-c', 'echo READY; for i in $(seq 0 1499); do until echo "x$i" >> "$F"; do :; done; done'])],
  ['Git Bash appends line by line to the new file', 'T', () => kid('C:\\Program Files\\Git\\bin\\bash.exe', ['-c', 'echo READY; for i in $(seq 0 1499); do until echo "x$i" >> "$T"; do :; done; done'])]
]
for (const [name, at, open] of loops) it(name, async () => {
  const start = await starter(); seed(oldId, 'o1\n'); seed(newId, 'n1\n'); const p = open(); await ready(p); let n = 0
  while (p.exitCode === null && n < 3000) { if (at === 'T') { mkdirSync(join(root, hashWorktreeId(oldId)), { recursive: true }); if (!existsSync(file(oldId)) && !existsSync(file(oldId) + '.merging')) writeFileSync(file(oldId), `o${n + 2}\n`) } await start(); n++; await sleep(5) }
  await ended(p); await start(); const all = everywhere(), miss = Array.from({ length: 1500 }, (_, i) => `x${i}`).filter((x) => !all.includes(x))
  check(`${name}, ${n} merges meanwhile: no line lost`, !miss.length && all.includes('o1') && all.includes('n1'), { lost: miss.length, which: miss.slice(0, 8), doubled: all.length - new Set(all).size, warnings: warned.length, first: warned[0], tree: tree() })
}, 120000)
