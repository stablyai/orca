import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getMainProcessLifecycleIdentity } from '../process-exits/main-process-lifecycle-identity'
import { CrashReportStore } from './crash-report-store'

const platform = process.platform
const current = getMainProcessLifecycleIdentity().mainProcessLaunchId
let directory: string
let trace: string
let store: CrashReportStore

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-exit-'))
  trace = path.join(directory, 'logs', 'main.trace.ndjson')
  await fs.mkdir(path.dirname(trace))
  store = CrashReportStore.fromUserData(directory)
  Object.defineProperty(process, 'platform', { value: 'win32' })
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: platform })
  await fs.rm(directory, { recursive: true, force: true })
})

function record(launch = 'previous', survived = false) {
  return store.record({
    source: 'renderer',
    processType: 'renderer',
    reason: 'killed',
    exitCode: 1,
    appVersion: '1.0',
    platform: 'win32',
    osRelease: '10',
    arch: 'x64',
    electronVersion: '42',
    chromeVersion: '140',
    details: {
      mainProcessLaunchId: launch,
      processGoneSpanId: `${launch}-span`,
      crashAttribution: 'concurrent-process-deaths',
      rendererUnresponsiveForMs: 142000,
      ...(survived ? { mainProcessSurvived: true } : {})
    }
  })
}

function crumb(launch: string, name = 'main_process_lifecycle_started', ms = 1000) {
  return `${JSON.stringify({
    type: 'effect-span',
    name: 'crash.breadcrumb',
    endTimeUnixNano: String(ms * 1e6),
    attributes: { 'breadcrumb.name': name, 'breadcrumb.data': { mainProcessLaunchId: launch } }
  })}\n`
}

function gone(launch: string) {
  return `${JSON.stringify({
    type: 'effect-span',
    name: 'electron.process_gone',
    spanId: `${launch}-span`,
    endTimeUnixNano: '1000000000',
    attributes: { 'app.main_process.launch_id': launch }
  })}\n`
}

const incident = crumb('previous') + gone('previous')
const next = crumb(current)

it('persists an abrupt whole-app exit only on the immediately preceding launch and retains the freeze', async () => {
  const older = await record('older')
  const previous = await record()
  const live = await record(current)
  await fs.writeFile(trace, crumb('older') + gone('older') + incident + next + gone(current))
  await store.listRecent()
  const reopened = CrashReportStore.fromUserData(directory)
  expect((await reopened.getById(older.id))?.details.mainProcessDiedAbruptly).toBeUndefined()
  expect((await reopened.getById(live.id))?.details.mainProcessDiedAbruptly).toBeUndefined()
  expect(await reopened.getById(previous.id)).toEqual({
    ...previous,
    details: { ...previous.details, mainProcessDiedAbruptly: true }
  })
  const text = await reopened.formatDiagnosticText(previous.id)
  expect(text).toContain('concurrent-process-deaths | whole-app-abrupt-exit')
  expect(text).toContain('rendererUnresponsiveForMs: 142000')
})

it('matches the incident after a long run and an earlier successful recovery', async () => {
  const report = await record()
  await fs.writeFile(
    trace,
    crumb('previous') +
      crumb('previous', 'activity').repeat(4000) +
      crumb('previous', 'renderer_recovery_reload_loaded') +
      gone('previous') +
      next
  )
  expect(await store.listRecent()).toEqual([
    { ...report, details: { ...report.details, mainProcessDiedAbruptly: true } }
  ])
})

it.each([
  [
    'Windows shutdown before the kill',
    crumb('previous') + crumb('previous', 'system_session_end') + gone('previous') + next
  ],
  ['Windows logoff after the kill', incident + crumb('previous', 'system_session_end') + next],
  ['normal quit', incident + crumb('previous', 'main_process_quit_committed') + next],
  ['install', incident + crumb('previous', 'updater_quit_and_install_started') + next],
  ['relaunch', incident + crumb('previous', 'app_relaunch_requested') + next],
  ['recovery', incident + crumb('previous', 'renderer_recovery_reload_loaded') + next],
  ['later activity', incident + crumb('previous', 'active', 12000) + next],
  ['missing', ''],
  ['rotated', gone('previous') + next],
  ['truncated', incident + next.trimEnd()],
  ['broken', `${incident}{\n${next}`],
  ['dropped', `${incident}{"type":"trace-record-dropped"}\n${next}`],
  ['different incident', crumb('previous') + gone('another') + next],
  ['intervening launch', incident + crumb('another') + next]
])('leaves the original report unchanged for %s evidence', async (_, contents) => {
  const report = await record()
  if (contents) {
    await fs.writeFile(trace, contents)
  }
  expect(await store.listRecent()).toEqual([report])
})

it('keeps a lone renderer crash when main survived even if that launch later ended abruptly', async () => {
  const report = await record('previous', true)
  await fs.writeFile(trace, incident + next)
  expect(await store.listRecent()).toEqual([report])
})
