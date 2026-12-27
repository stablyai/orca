// LAB ONLY. Does a detached child outlive a process that released its kill-on-close job, whichever job came first?
// Written before the run: child-first is expected to lose the detached child, job-first to keep it, 5 of 5 on both.
import * as fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
const find = (dir, re) =>
  fs
    .readdirSync(dir, { recursive: true })
    .map((f) => join(dir, f))
    .filter((f) => re.test(f))
const CHILD = `
const { spawn, spawnSync } = require('node:child_process')
const [addonPath, order] = process.argv.slice(-2)
const addon = require(addonPath)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const whoami = () => new Promise((r) => spawn('whoami.exe', ['/logonid'], { windowsHide: true }).on('exit', r))
;(async () => {
  if (order === 'child-first') await whoami()
  const job = addon.createKillOnCloseJob(true)
  const assigned = addon.assignProcessToJob(job, process.pid)
  if (order === 'job-first') await whoami()
  const host = spawn('ping.exe', ['-n', '40', '127.0.0.1'], { detached: true, stdio: 'ignore', windowsHide: true })
  host.unref()
  await wait(1000)
  const released = addon.releaseJob(job)
  require('node:fs').writeSync(1, JSON.stringify({ assigned, released, host: host.pid, bun: process.versions.bun ?? null }) + '\\n')
  process.exit(0)
})()
`
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
export async function jobOrder(APP, say, need) {
  const file = 'C:\\wd3\\job-order-child.cjs'
  fs.writeFileSync(file, CHILD)
  const addon = find(join(APP, 'resources'), /windows.process.tree.*\.node$/i).find(
    (f) => !f.includes('arm64')
  )
  const [helper] = find(join(APP, 'resources'), /bun-aot[\\/][^\\/]*\.exe$/i)
  say('files', JSON.stringify({ addon, helper }))
  need(addon && helper, 'files missing')
  const out = {}
  for (const [name, exe, env] of [
    ['node', process.execPath, {}],
    ['bun', helper, { BUN_BE_BUN: '1' }]
  ]) {
    for (const order of ['child-first', 'job-first']) {
      const kept = []
      for (let i = 0; i < 5; i++) {
        const r = spawnSync(exe, [file, addon, order], {
          env: { ...process.env, ...env },
          encoding: 'utf8',
          timeout: 30000,
          windowsHide: true
        })
        const x = JSON.parse(r.stdout || 'null')
        need(
          x?.assigned && x.released && Boolean(x.bun) === (name === 'bun'),
          `${name} ${order}: ${r.stdout} ${r.stderr}`
        )
        await new Promise((r) => setTimeout(r, 1000))
        kept.push(alive(x.host))
        if (kept.at(-1)) {
          process.kill(x.host)
        }
      }
      out[`${name} ${order}`] = kept.filter(Boolean).length
      say('kept', `${name} ${order} ${out[`${name} ${order}`]} of 5`)
    }
  }
  for (const n of ['node', 'bun']) {
    need(out[`${n} child-first`] === 0 && out[`${n} job-first`] === 5, JSON.stringify(out))
  }
  return out
}
