// #83953: while a phone of another computer holds Orca's own moves, WSL projects must not start offline. Made-up device rows, nothing paired or sent.
// Needs the shared qa library beside it and distro qarun. The first two verdicts must FAIL on main.
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { answers } from './bridge-drop.mjs'
import { begin, paths, quit, record, use, watch } from './settle.mjs'
import { cases, verdict } from './mv.mjs'

const { step, log, js, mainJs, sleep } = q
const TAG = 'op', W = 'offp', DAY = 86400000
const ENV = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on', ORCA_QA_WSL_BRIDGE_OFFLINE: 'on' }
const hash = () => createHash('sha256').update(randomUUID()).digest('hex')
let dir

function phoneSeen(ago) {
  const at = Date.now() - ago, base = { pairedAt: at - 60000, pairingReach: 'this-computer' }
  writeFileSync(join(dir, 'orca-devices.json'), JSON.stringify([
    { ...base, deviceId: 'qa-other-computer', name: 'QA other computer', tokenHash: hash(), scope: 'runtime', lastSeenAt: Date.now() },
    { ...base, deviceId: 'qa-phone', name: 'QA phone', tokenHash: hash(), scope: 'mobile', lastSeenAt: at, parentDeviceId: 'qa-other-computer', phoneKey: 'qa-phone-key' }
  ]))
  log(`device rows written, phone last seen ${ago / DAY} days ago`)
}
const listed = () => JSON.parse(readFileSync(join(dir, 'orca-devices.json'), 'utf8')).map((d) => d.deviceId)
const offline = () => js('return g().wslBridgeOffline===true')

async function held() {
  await begin(TAG, W); dir = await mainJs(`return require('electron').app.getPath('userData')`); log('profile ' + dir)
  await quit(); phoneSeen(0)
  await step('start, offline and automatic moves on, phone seen now', () => q.startApp(TAG, ENV)); await sleep(12000)
  const rows = listed(); if (!rows.includes('qa-phone')) throw new Error('SETUP: the phone row is gone ' + rows)
  verdict('projects are not offline while the phone holds the moves', (await offline()) === false, await js('return g().wslBridgeOffline'))
  const opened = await step('open the project', () => openIt(paths(W)[0]).catch(String))
  const answer = await answers().catch(String)
  verdict('the project opens and its terminal answers', !!opened?.id && !!answer && !/error/i.test(String(answer)), [opened?.path, answer])
  const moved = await watch(TAG, W, 120000, (m) => m, true)
  verdict('Orca does not move it by itself for 2 min', moved === false, record(TAG))
  await q.shot('held')
}

// same profile: the phone no longer counts, so offline and the automatic move both come back
async function lapsed() {
  if (!dir) throw new Error('SETUP: the first case did not run')
  phoneSeen(31 * DAY)
  await step('start, phone last seen 31 days ago', () => q.startApp(TAG, ENV)); await sleep(3000)
  const now = await offline(), already = await js(`return Object.values(g().worktreesByRepo).flat().some(w=>w.path===A.l)`, { l: paths(W)[1] })
  verdict('projects are offline again', now === true, { offline: now, already })
  verdict('and Orca moves them by itself', await watch(TAG, W, 420000, (m) => m, true), record(TAG))
  const opened = await step('open it on the host', () => openIt(paths(W)[1]).catch(String))
  verdict('the moved project opens on the host', opened?.path === paths(W)[1], opened)
  await q.shot('lapsed')
}

export async function run() { app(); use(q.root); await cases(['phone holds the moves', held], ['phone no longer counts', lapsed]) }
