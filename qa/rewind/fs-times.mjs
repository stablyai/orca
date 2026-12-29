// average time of single file calls from Windows on a folder of a distro over the share
import { lstat, mkdir, realpath, readlink } from 'node:fs/promises'
const N = 200
for (const d of ['qaalp', 'qarun']) for (const deep of ['qa-times', 'qa-times/a/b/c/d']) {
  const f = `\\\\wsl.localhost\\${d}\\home\\u\\${deep.replaceAll('/', '\\')}`; await mkdir(f, { recursive: true }); await lstat(f)
  const calls = { 'realpath(folder)': () => realpath(f), 'mkdir(folder, recursive)': () => mkdir(f, { recursive: true }), 'lstat(folder)': () => lstat(f), 'lstat(missing file)': () => lstat(f + '\\missing').catch((e) => { if (e.code !== 'ENOENT') throw e }) }
  for (const round of [1, 2]) for (const [n, c] of Object.entries(calls)) { const t = []; for (let i = 0; i < N; i++) { const s = performance.now(); await c(); t.push(performance.now() - s) } t.sort((a, b) => a - b); console.log(`TIMES ${d} ${deep} round ${round} ${n}: average ${(t.reduce((a, b) => a + b) / N).toFixed(2)} ms, median ${t[N / 2].toFixed(2)}, slowest ${t.at(-1).toFixed(1)}`) }
}
