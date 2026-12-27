// LAB ONLY: drives the product's own SSH deploy code against a real Windows OpenSSH server.
import * as fs from 'node:fs'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { setAppEnvironment } from '@@/shared/app-lifecycle/app-environment'
import { SshConnection } from '@@/main/ssh/connection/ssh-connection'
import { resolveOrcadRemoteContext } from '@@/main/managed-server/install/orcad-remote-context'
import {
  managedOrcadSlot,
  managedOrcadDeployPolicy
} from '@@/main/managed-server/lifecycle/orcad-managed-runtime-context'
import { deployOrcadForHost } from '@@/main/managed-server/lifecycle/orcad-bun-deploy'
import { deployOrcad } from '@@/main/managed-server/install/orcad-remote-deploy'
import {
  ensureManagedOrcadServing,
  forgetManagedOrcadServingVerdict
} from '@@/main/managed-server/lifecycle/orcad-managed-serving'
import { stopOrcadSlot } from '@@/main/managed-server/activation/orcad-slot-stop'
import { materializeOrcadArtifact } from '@@/main/orcad/artifact-slots/orcad-artifact-materializer'
export type J = ReturnType<typeof JSON.parse>
export const L = 'C:\\lab',
  user = process.env.LABUSER!,
  run = join(L, 'run', user),
  home = `C:\\Users\\${user}`,
  R = join(home, '.orca-remote')
fs.mkdirSync(join(run, 'app'), { recursive: true })
export const T0 = Date.now()
export const say = (...a: unknown[]) =>
  console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6), ...a)
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const until = async <T>(n: string, f: () => Promise<T> | T, ms = 60000): Promise<T> => {
  const e = Date.now() + ms
  let last: J
  while (Date.now() < e) {
    try {
      const v = await f()
      if (v) {
        return v
      }
    } catch (x) {
      last = x
    }
    await sleep(300)
  }
  throw new Error(`timeout: ${n} ${last?.message ?? ''}`)
}
const SSH = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'
const sshArgs =
  `-i|${L}\\id|-o|StrictHostKeyChecking=no|-o|UserKnownHostsFile=C:/lab/known|-o|IdentitiesOnly=yes|-o|BatchMode=yes|${user}@127.0.0.1`.split(
    '|'
  )
export const remote = (cmd: string, arg?: unknown, ms = 200000): J => {
  const b = arg === undefined ? '' : ` ${Buffer.from(JSON.stringify(arg)).toString('base64')}`
  const r = spawnSync(SSH, [...sshArgs, `node C:/lab/remote.cjs ${cmd}${b}`], {
    encoding: 'utf8',
    timeout: ms,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const m = /LAB ([A-Za-z0-9+/=]+)/.exec(r.stdout ?? '')
  if (!m) {
    throw new Error(`remote ${cmd}: exit ${r.status} ${(r.stdout + r.stderr).slice(0, 800)}`)
  }
  const x = JSON.parse(Buffer.from(m[1]!, 'base64').toString())
  if (!x.ok) {
    throw new Error(`remote ${cmd}: ${x.e}`)
  }
  return x.r
}
export const ps = (script: string): string =>
  execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 1 << 26
  }).trim()
export type P = {
  id: number
  ppid: number
  name: string
  path: string
  cmd: string
  s: number
  ws: number
  pws: number
  priv: number
}
export const census = (): P[] =>
  JSON.parse(
    ps(`$u=@{}; Get-Process -IncludeUserName -EA 0 | ? { $_.UserName -like '*\\${user}' } | % { $u[[int]$_.Id]=1 }
$m=@{}; Get-CimInstance Win32_PerfRawData_PerfProc_Process | % { $m[[int]$_.IDProcess]=$_ }
ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | ? { $u[[int]$_.ProcessId] } | % { $q=$m[[int]$_.ProcessId]; @{ id=[int]$_.ProcessId; ppid=[int]$_.ParentProcessId; name=$_.Name; path="$($_.ExecutablePath)"; cmd="$($_.CommandLine)"; s=[int]$_.SessionId; ws=[long]$_.WorkingSetSize; pws=[long]$q.WorkingSetPrivate; priv=[long]$_.PrivatePageCount*1 } })`)
  )
export const kindOf = (p?: P) =>
  !p
    ? 'gone'
    : /\\runtimes\\node-[a-f0-9]{64}\\node\.exe$/i.test(p.path)
      ? 'node'
      : /\\orcad\.exe$/i.test(p.path)
        ? 'bun'
        : p.path
export const daemons = (c = census()) =>
  c.filter((p) => /daemon-entry/.test(p.cmd) && /node\.exe|orcad\.exe/i.test(p.name))
export const target = {
  id: 'lab',
  label: 'lab',
  host: '127.0.0.1',
  port: 22,
  username: user,
  identityFile: `${L}\\id`,
  identitiesOnly: true,
  source: 'manual' as const
}
export let connection = new SshConnection(target as never, { onStateChange: () => {} })
export const newConnection = async () => {
  connection = new SshConnection(target as never, { onStateChange: () => {} })
  await connection.connect()
}
export let appVersion = '1.4.990'
export const offer = (v: string, bun: boolean) => {
  appVersion = v
  process.env.ORCA_ORCAD_TEMPLATE_PATH = join(L, 'tpl', `${v}-node`)
  if (bun) {
    process.env.ORCA_ORCAD_BUN_TEMPLATE_PATH = join(L, 'tpl', `${v}-bun`)
  } else {
    delete process.env.ORCA_ORCAD_BUN_TEMPLATE_PATH
  }
}
setAppEnvironment({
  getPath: (n) => (n === 'userData' ? join(run, 'app') : run),
  getAppPath: () => run,
  getVersion: () => appVersion,
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})
export const port = 20000 + (process.pid % 20000)
export const context = () => resolveOrcadRemoteContext(target as never, connection as never)
export const active = () => JSON.parse(fs.readFileSync(join(R, 'orcad-active.json'), 'utf8')).active
export const verdict = (): J => {
  try {
    return JSON.parse(fs.readFileSync(join(R, 'orcad-runtime-fallback.json'), 'utf8'))
  } catch (e: J) {
    return e.code
  }
}
/** self: the Bun slot with no Node partner record, so its terminal daemon also runs on Bun. */
export const deploy = async (self = false): Promise<J> => {
  const t = Date.now()
  const c = await context()
  const slot = managedOrcadSlot(c as never, port)
  const localOrcadDir = await materializeOrcadArtifact(
    c.serverTarget,
    self ? { templateDir: process.env.ORCA_ORCAD_BUN_TEMPLATE_PATH! } : {}
  )
  const none = { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: null }
  const input = {
    ...slot,
    localOrcadDir,
    target: c.serverTarget,
    ...managedOrcadDeployPolicy(c as never, appVersion, 'update'),
    census: none,
    recountCensus: async () => none,
    appVersion
  } as never
  const result = self ? await deployOrcad(input) : (await deployOrcadForHost(input)).result
  say('deploy', appVersion, `${Date.now() - t} ms`, JSON.stringify(result).slice(0, 600))
  return result
}
export const serving = async (kind: string) => {
  let last = ''
  const p = await until(
    `serving ${kind}`,
    () => {
      const s = remote('status')
      const q = census().find((x) => x.id === s.meta.pid)
      last = kindOf(q)
      return last === kind && q
    },
    90000
  ).catch((e) => {
    throw new Error(`${e.message} last=${last}`)
  })
  say('serving on', kind, 'pid', (p as P).id, (p as P).path.replace(home, '~'))
  return p as P
}
export const connect = async (n = 1) => {
  forgetManagedOrcadServingVerdict('env')
  const t = Date.now()
  const v = await ensureManagedOrcadServing({
    environment: { id: 'env', name: 'lab' } as never,
    target: target as never,
    connection: connection as never,
    remotePort: port,
    probe: async () => {
      try {
        remote('rpc', { method: 'status.get', params: null, ms: 4000 })
        return true
      } catch {
        return false
      }
    }
  } as never)
  say(`connect ${n}: ${Date.now() - t} ms`, JSON.stringify(v).slice(0, 400))
  return v as J
}
export const kill = async (pid: number) => {
  ps(`Stop-Process -Id ${pid} -Force; Wait-Process -Id ${pid} -Timeout 20 -EA 0; exit 0`)
  say('killed', pid)
}
export const stop = async (pid: number) => {
  const c = await context()
  const r = await stopOrcadSlot(
    managedOrcadSlot(c as never, port) as never,
    `${home.replaceAll('\\', '/')}/.orca-remote/orcad-${active()}`,
    true,
    pid
  )
  say('product stop:', r)
  return r
}
