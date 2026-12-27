// #85787: the account history of one build, real WSL, made-up accounts. Copied into the app checkout by the job; the driver compares two builds.
import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { onWslDistroGateNote } from '../../../wsl/discovery/wsl-background-distro-gate'
import { runWslGuestNodeHelper } from '../../../wsl/execution/wsl-guest-node-helper'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { runWslClaudeProfileSetup } from '../../../claude-accounts/profiles/wsl/claude-profile-wsl-setup'
import { requireRunningNow, WslAddressChecks } from '../../../claude-accounts/profiles/wsl/claude-profile-wsl-address'
import { WslCodexAccountHistoryLaunches } from './wsl-codex-account-history'

const out = process.env.QA_SIDE!, H = '/home/u', share = `${H}/.local/share/orca`, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const say = (s: string) => appendFileSync(join(out, 'side.txt'), `${new Date().toISOString().slice(11, 23)} ${s}\n`)
const guest = (...a: string[]) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'u', '--', '/usr/local/bin/node', process.env.QA_GUEST!, ...a], { encoding: 'utf8', windowsHide: true }); if (r.status) throw new Error('guest ' + r.stdout + r.stderr); return r.stdout.trim() }
const up = () => spawnSync('wsl.exe', ['--list', '--running', '--quiet'], { encoding: 'utf16le' }).stdout.split(/\r?\n/).map((x) => x.trim()).filter((x) => /^qa/.test(x)).sort().join()
const linux = (f: string) => `/mnt/${f[0]!.toLowerCase()}${f.slice(2).replaceAll('\\', '/')}`
const snap = (n: string) => say(`SNAP ${n}: ${guest('snap', linux(join(out, `${n}.json`)))}; running ${up()}`)
const helperRuns: unknown[] = [], warned: string[] = []
console.warn = (...a: unknown[]) => { warned.push(a.map((x) => (x instanceof Error ? x.message : typeof x === 'string' ? x : JSON.stringify(x))).join(' ').slice(0, 600)) }
setAppEnvironment({ getPath: () => process.env.QA_USERDATA!, getAppPath: () => process.cwd(), getVersion: () => '0.0.0', isPackaged: () => false, onWillQuit: () => {}, exit: () => {}, getAppMetrics: () => [] })
const launches = () => new WslCodexAccountHistoryLaunches({
  runHelper: async (args) => { const text = await runWslGuestNodeHelper(args); helperRuns.push({ distro: args.distro, args: args.helperArgs, text }); return text },
  requireRunning: (d) => assertWslUncPathRunning('', d, { fresh: true }),
  subscribeStops: (l) => onWslDistroGateNote((n) => { if (n.kind === 'stopped') l([n.distro], []) })
})
const codex = async (shared: boolean, distro = 'qarun') => { const l = launches(); for (const k of ['qa-a', 'qa-b']) await l.run({ distro, accountHome: `${share}/codex-accounts/${k}/home`, storeHome: `${H}/.codex`, shared }, { forLaunch: k === 'qa-a' }); await sleep(12000) }
const account = (id: string, d: string) => ({ id, email: `${id}@example.invalid`, managedAuthRuntime: 'wsl', wslDistro: d, managedAuthPath: `${share}/claude-profiles/${id}/home`, wslLinuxAuthPath: `${share}/claude-profiles/${id}/home`, authMethod: 'subscription-oauth', createdAt: 1, updatedAt: 1, lastAuthenticatedAt: 1 })
const checks = (d: string) => new WslAddressChecks(() => ({ claudeManagedAccounts: [account('qa-ca', d), account('qa-cb', d)], agentDefaultEnv: {} }) as never, new Map())
afterAll(() => writeFileSync(join(out, 'runs.json'), JSON.stringify({ helperRuns, warned }, null, 1)))

it('account history', async () => {
  expect(spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()).toBe(process.env.QA_SIDE_SHA)
  say(guest('seed')); snap('0-seed'); expect(up()).toBe('qarun')
  await codex(true); snap('1-codex-shared'); await codex(true); snap('2-codex-shared-again'); await codex(false); snap('3-codex-unshared'); await codex(true); snap('4-codex-shared-after-undo')
  for (const k of ['qa-ca', 'qa-cb']) await runWslClaudeProfileSetup('qarun', H, k); snap('5-claude-setup')
  for (const k of ['qa-ca', 'qa-cb']) await runWslClaudeProfileSetup('qarun', H, k, requireRunningNow('qarun')); snap('6-claude-setup-again')
  spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'u', '--', 'sh', '-c', `printf '{"theme":"qa-new"}\\n' > ${H}/.claude/settings.json`]); for (const k of ['qa-ca', 'qa-cb']) await runWslClaudeProfileSetup('qarun', H, k); snap('7-claude-settings-changed')
  await checks('qarun').scan('qarun', H, 'qa-ca'); snap('8-claude-address')
  const before = up(); await codex(true, 'qastop'); const setup = await runWslClaudeProfileSetup('qastop', H, 'qa-ca', requireRunningNow('qastop')).then(() => 'ran', (e) => String(e.message).slice(0, 200)); await checks('qastop').scan('qastop', H, 'qa-ca'); await sleep(3000); say(`STOPPED before ${before}; after ${up()}; Claude setup said: ${setup}`)
  readFileSync(join(out, '8-claude-address.json'))
}, 900_000)
