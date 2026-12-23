import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  windowsPowerShellPath,
  windowsSystem32Binary
} from '@orca/process-host/windows-system-binary'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  clearServeSupervisorBrake,
  readServeSupervisorBrake
} from '../runtime/serve/supervision/serve-supervisor-brake'
import type { ServeServiceSpec } from '../runtime/serve/supervision/serve-service-unit'
import type { ServeServiceRun } from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import type { ServeServiceStatus } from './serve-service'
import { stopWindowsServeTask } from './serve-service-windows-stop'

export type WindowsServeTaskSpec = Extract<ServeServiceSpec, { manager: 'schtasks' }>

async function schtasks(run: ServeServiceRun, args: string[]): Promise<void> {
  const result = await run(windowsSystem32Binary('schtasks.exe'), args)
  if (result.code !== 0) {
    throw new RuntimeClientError(
      'service_manager_failed',
      `\`schtasks ${args.join(' ')}\` failed: ${result.out.trim() || `exit ${String(result.code)}`}`
    )
  }
}

function powershell(run: ServeServiceRun, script: string): ReturnType<ServeServiceRun> {
  return run(windowsPowerShellPath(), ['-NoProfile', '-NonInteractive', '-Command', script])
}

/** whoami's `DOMAIN\user`: in an SSH session USERDOMAIN can name a workgroup that holds no such account. */
export async function windowsServeTaskUser(
  run: ServeServiceRun,
  env: NodeJS.ProcessEnv
): Promise<string> {
  const result = await run(windowsSystem32Binary('whoami.exe'), [])
  const full = result.code === 0 ? result.out.trim() : ''
  // A name outside the console code page comes back mangled; the environment has it whole.
  if (/^[^\\\r\n]+\\[^\\\r\n]+$/.test(full) && !full.includes('\uFFFD')) {
    return full
  }
  const name = env.USERNAME ?? ''
  const domain = env.USERDOMAIN ?? env.COMPUTERNAME ?? ''
  return domain && name ? `${domain}\\${name}` : name
}

/**
 * An elevated install (an administrator's SSH session) creates the profile folder owned by Administrators, and the
 * task's unelevated server then cannot restrict the folder to its user and refuses to start.
 */
async function ownProfileFolder(
  run: ServeServiceRun,
  userDataPath: string,
  user: string
): Promise<string | null> {
  await mkdir(userDataPath, { recursive: true })
  // Setting an owner needs elevation even when it would not change, so a folder the user owns is left alone.
  const owned = await powershell(
    run,
    `(Get-Acl -LiteralPath '${userDataPath.replaceAll("'", "''")}').GetOwner([Security.Principal.SecurityIdentifier]).Value -eq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value`
  )
  if (owned.code === 0 && owned.out.trim() === 'True') {
    return null
  }
  const result = await run(windowsSystem32Binary('icacls.exe'), [userDataPath, '/setowner', user])
  return result.code === 0
    ? null
    : `Could not make ${user} the owner of ${userDataPath}; an install from an elevated shell can.`
}

/**
 * A task registered from an elevated shell is the administrators', and its own user may only read it: a later
 * reinstall from that user's normal shell would fail after the old server had already stopped.
 */
async function grantTaskToItsUser(run: ServeServiceRun, name: string): Promise<string | null> {
  const result = await powershell(
    run,
    [
      '$s = New-Object -ComObject Schedule.Service; $s.Connect()',
      `$t = $s.GetFolder('\\').GetTask('${name}')`,
      '$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
      '$sd = $t.GetSecurityDescriptor(4)',
      'if ($sd -notlike "*;FA;;;$sid)*") { $t.SetSecurityDescriptor($sd.Insert($sd.IndexOf(\'(\'), "(A;;FA;;;$sid)"), 0) }'
    ].join('; ')
  )
  return result.code === 0
    ? null
    : `The task's user could not be given rights on it: ${result.out.trim().slice(0, 200)}`
}

/** Registers the task and starts it; a reinstall first stops the old task's server, leaving the terminal daemon. */
export async function installWindowsServeTask(
  spec: WindowsServeTaskSpec,
  run: ServeServiceRun,
  userDataPath: string
): Promise<Record<string, unknown>> {
  const notes = [await ownProfileFolder(run, userDataPath, spec.user)]
  await stopWindowsServeTask(spec, run, userDataPath)
  await mkdir(dirname(spec.unitPath), { recursive: true })
  // schtasks reads task XML as UTF-16.
  await writeFile(spec.unitPath, `\uFEFF${spec.content}`, 'utf16le')
  await writeFile(spec.launchScript.path, spec.launchScript.content)
  // Reinstalling retries a supervisor stopped by the crash-loop brake.
  clearServeSupervisorBrake(userDataPath)
  await schtasks(run, ['/Create', '/TN', spec.name, '/XML', spec.unitPath, '/F'])
  notes.push(await grantTaskToItsUser(run, spec.name))
  await schtasks(run, ['/Run', '/TN', spec.name])
  const said = notes.filter((note) => note !== null)
  return {
    installed: true,
    manager: spec.manager,
    name: spec.name,
    unitPath: spec.unitPath,
    logPath: spec.logPath,
    ...(said.length > 0 ? { notes: said } : {})
  }
}

/** `schtasks /Query` answers in the system's language; the state of Get-ScheduledTask reads the same in all of them. */
async function readTaskState(run: ServeServiceRun, name: string): Promise<string | null> {
  // A missing task is an ObjectNotFound error, which alone would make PowerShell exit 1.
  const result = await powershell(
    run,
    `$t = Get-ScheduledTask -TaskPath '\\' -TaskName '${name}' -ErrorAction SilentlyContinue -ErrorVariable e; ` +
      "if ($t) { $t.State.ToString(); exit 0 }; if ($e | Where-Object { $_.CategoryInfo.Category -ne 'ObjectNotFound' }) { exit 1 }; 'not registered'; exit 0"
  )
  return result.code === 0 ? result.out.trim() || null : null
}

export async function readWindowsServeTaskStatus(
  spec: WindowsServeTaskSpec,
  run: ServeServiceRun,
  userDataPath: string
): Promise<ServeServiceStatus> {
  const state = await readTaskState(run, spec.name)
  const base = {
    installed: existsSync(spec.unitPath),
    manager: spec.manager,
    name: spec.name,
    unitPath: spec.unitPath,
    pid: null,
    gaveUp: readServeSupervisorBrake(userDataPath)?.gaveUp?.reason ?? null
  }
  return state === null
    ? { ...base, verdict: 'unverifiable', detail: 'Task Scheduler did not answer' }
    : { ...base, verdict: state === 'Running' ? 'live' : 'exited', detail: state }
}

/** Stops the server as a reinstall does, then removes the task and its files. */
export async function removeWindowsServeTask(
  spec: WindowsServeTaskSpec,
  run: ServeServiceRun,
  userDataPath: string
): Promise<Record<string, unknown>> {
  await stopWindowsServeTask(spec, run, userDataPath)
  const schtasksPath = windowsSystem32Binary('schtasks.exe')
  const deleted = await run(schtasksPath, ['/Delete', '/TN', spec.name, '/F'])
  // The files go only once the task is known to be gone: an unanswered query leaves that unknown.
  if (deleted.code !== 0 && (await readTaskState(run, spec.name)) !== 'not registered') {
    throw new RuntimeClientError(
      'service_manager_failed',
      `\`schtasks /Delete /TN ${spec.name} /F\` failed: ${deleted.out.trim() || `exit ${String(deleted.code)}`}`
    )
  }
  await rm(spec.unitPath, { force: true })
  await rm(spec.launchScript.path, { force: true })
  return {
    removed: deleted.code === 0,
    manager: spec.manager,
    name: spec.name,
    unitPath: spec.unitPath
  }
}
