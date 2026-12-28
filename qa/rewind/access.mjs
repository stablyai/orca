// one JSON line: what this process may do in a drive folder through the share, and as C:\. node access.mjs <label> <out file>
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
const [, , label, out] = process.argv, tag = label.replace(/\W+/g, '-'), W = '\\\\wsl.localhost\\qarun\\mnt\\c\\qaacc', C = 'C:\\qaacc', t = (f) => { try { const r = f(); return r === undefined ? 'ok' : r } catch (e) { return e.code ?? String(e).slice(0, 80) } }
const look = (d) => ({ list: t(() => fs.readdirSync(d).length + ' names'), stat: t(() => 'dev ' + fs.statSync(d, { bigint: true }).dev), read: t(() => fs.readFileSync(d + '\\seed.txt', 'utf8').trim()), write: t(() => fs.writeFileSync(`${d}\\w-${tag}.txt`, 'x')), mkdir: t(() => fs.mkdirSync(`${d}\\d-${tag}`)), rename: t(() => fs.renameSync(`${d}\\w-${tag}.txt`, `${d}\\d-${tag}\\w.txt`)), rm: t(() => fs.rmSync(`${d}\\d-${tag}`, { recursive: true })) })
const r = { elevated: spawnSync('net.exe', ['session']).status === 0, share: look(W), drive: look(C), tmpDev: t(() => String(fs.statSync('\\\\wsl.localhost\\qarun\\tmp', { bigint: true }).dev)), mntList: t(() => fs.readdirSync('\\\\wsl.localhost\\qarun\\mnt').join()), mntcTop: t(() => fs.readdirSync('\\\\wsl.localhost\\qarun\\mnt\\c').length) }
fs.appendFileSync(out, `ACCESS ${label} | ${JSON.stringify(r)}\n`)
