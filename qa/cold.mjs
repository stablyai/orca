import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const require = createRequire(import.meta.url), [mode, arg] = process.argv.slice(2)
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const repo = 'Q:\\repo', nm = (w) => join(w, 'node_modules'), dir = (i) => join('p' + (i % 1000), 'lib', 'd' + i)
if (mode === 'make') {
  mkdirSync(repo); git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 'q@example.invalid'); git(repo, 'config', 'user.name', 'q'); git(repo, 'config', 'gc.auto', '0')
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n'); for (let i = 0; i < 2000; i++) { mkdirSync(join(repo, 's' + (i % 100)), { recursive: true }); writeFileSync(join(repo, 's' + (i % 100), i + '.ts'), 'export const x = ' + i + '\n') }
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'x')
  for (const n of ['w1', 'w2', 'w3', 'w4']) { const w = 'Q:\\' + n; git(repo, 'worktree', 'add', '-q', '-b', n, w)
    for (let i = 0; i < 12000; i++) { const d = join(nm(w), dir(i)); mkdirSync(d, { recursive: true }); for (let j = 0; j < 10; j++) writeFileSync(join(d, 'f' + j + '.js'), 'module.exports = ' + i * j + '\n') } }
  console.log('made 4 workspaces, each 2001 tracked + 120000 ignored files in 12000 folders'); process.exit(0)
}
if (mode === 'look') {
  const w = 'Q:\\w1', { assertNothingHeldOnWindows } = require('./fixed.cjs'); let p
  const count = { none: 0, one: 1, twenty: 20, hundred: 100, held: 0 }[arg]
  for (let k = 0; k < count; k++) openSync(join(nm(w), dir(k * 113 + 7), 'f5.js'), 'r')
  if (arg === 'held') { p = spawn('pwsh', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${join(nm(w), dir(6007), 'f5.js')}','Open','Read','ReadWrite'); 'ready'; Start-Sleep 600`], { stdio: ['ignore', 'pipe', 'inherit'] }); await new Promise((r) => p.stdout.on('data', r)) }
  const t = performance.now(), r = await assertNothingHeldOnWindows(w).then(() => 'nothing held', (e) => e.code + ' ' + e.path)
  console.log(`look, cold, open: ${arg} | ${r} | ${(performance.now() - t).toFixed(1)} ms`); p?.kill(); process.exit(0)
}
const w = ['Q:\\w1', 'Q:\\w2', 'Q:\\w3', 'Q:\\w4'].find((x) => existsSync(x)), t = performance.now()
const r = await require(`./${arg}.cjs`).removeWindowsCheckout(repo, w, false, {}).then(() => 'deleted', (e) => e.message.slice(0, 200))
console.log(`whole deletion, cold, ${arg}, nothing open | ${r} | ${((performance.now() - t) / 1000).toFixed(1)} s | gone ${!existsSync(w)}`); process.exit(0)
