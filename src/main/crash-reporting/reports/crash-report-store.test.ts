import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getMainProcessLifecycleIdentity } from '../process-exits/main-process-lifecycle-identity'
import {
  isWindowsAbruptExitCandidate,
  shouldRecordProcessGoneCrash
} from '../process-exits/process-gone-classification'
import { CrashReportStore } from './crash-report-store'

const originalPlatform = process.platform
const currentLaunch = getMainProcessLifecycleIdentity().mainProcessLaunchId

function traceCrumb(launch: string, name = 'main_process_lifecycle_started', ms = 1000): string {
  return `${JSON.stringify({
    type: 'effect-span',
    name: 'crash.breadcrumb',
    endTimeUnixNano: String(ms * 1e6),
    attributes: { 'breadcrumb.name': name, 'breadcrumb.data': { mainProcessLaunchId: launch } }
  })}\n`
}

function traceProcessGone(launch: string, spanId: string): string {
  return `${JSON.stringify({
    type: 'effect-span',
    name: 'electron.process_gone',
    spanId,
    endTimeUnixNano: '1000000000',
    attributes: { 'app.main_process.launch_id': launch }
  })}\n`
}

describe('CrashReportStore', () => {
  const dirs: string[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
  })

  it('does not overwrite retained crash reports when attachDetails fails to read disk', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-crash-store-'))
    dirs.push(dir)
    const filePath = path.join(dir, 'crash-reports.json')
    const store = new CrashReportStore(filePath)

    const first = await store.record({
      source: 'renderer',
      processType: 'Tab',
      reason: 'crashed',
      exitCode: -1073741819,
      appVersion: '1.4.285',
      platform: 'win32',
      osRelease: '10.0.22631',
      arch: 'x64',
      electronVersion: '45.4.1',
      chromeVersion: '140.0.0.0',
      details: {}
    })

    const readSpy = vi
      .spyOn(fs, 'readFile')
      .mockRejectedValue(Object.assign(new Error('sharing violation'), { code: 'EBUSY' }))
    const attached = await store.attachDetails(first.id, { ptyTreeMemoryAtDeathMemoryMB: 120 })
    expect(attached).toBeNull()
    readSpy.mockRestore()

    const retained = await store.listRecent()
    expect(retained).toHaveLength(1)
    expect(retained[0]?.id).toBe(first.id)
  })

  describe('Windows exit 143 abrupt-exit attribution', () => {
    let dir: string
    let tracePath: string
    let store: CrashReportStore

    beforeEach(async () => {
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-abrupt-exit-'))
      dirs.push(dir)
      tracePath = path.join(dir, 'logs', 'main.trace.ndjson')
      await fs.mkdir(path.dirname(tracePath))
      store = CrashReportStore.fromUserData(dir)
      Object.defineProperty(process, 'platform', { value: 'win32' })
    })

    afterEach(() => {
      Object.defineProperty(process, 'platform', { value: originalPlatform })
    })

    function recordWindowsRendererExit(
      targetStore: CrashReportStore,
      reason: 'crashed' | 'killed',
      exitCode: number,
      spanId: string,
      extraDetails: Record<string, unknown> = {}
    ) {
      return targetStore.record({
        source: 'renderer',
        processType: 'renderer',
        reason,
        exitCode,
        appVersion: '1.4.327',
        platform: 'win32',
        osRelease: '10.0.26200',
        arch: 'x64',
        electronVersion: '45.8.2',
        chromeVersion: '146.0.0.0',
        details: {
          mainProcessLaunchId: 'previous',
          processGoneSpanId: spanId,
          crashAttribution: 'concurrent-process-deaths',
          ...extraDetails
        }
      })
    }

    it('marks Windows exit 143 and killed exit 1 as abrupt exits', async () => {
      const exit143 = await recordWindowsRendererExit(store, 'crashed', 143, 'span-143')
      const killed1 = await recordWindowsRendererExit(store, 'killed', 1, 'span-killed')
      const av = await recordWindowsRendererExit(store, 'crashed', -1073741819, 'span-av')
      const bp = await recordWindowsRendererExit(store, 'crashed', -2147483645, 'span-bp')
      await fs.writeFile(
        tracePath,
        [
          traceCrumb('previous'),
          traceProcessGone('previous', 'span-143'),
          traceProcessGone('previous', 'span-killed'),
          traceProcessGone('previous', 'span-av'),
          traceProcessGone('previous', 'span-bp'),
          traceCrumb(currentLaunch)
        ].join('')
      )

      await store.listRecent()
      const reopened = CrashReportStore.fromUserData(dir)
      const [exit143After, killed1After, avAfter, bpAfter] = await Promise.all([
        reopened.getById(exit143.id),
        reopened.getById(killed1.id),
        reopened.getById(av.id),
        reopened.getById(bp.id)
      ])

      expect(exit143After?.details.mainProcessDiedAbruptly).toBe(true)
      expect(killed1After?.details.mainProcessDiedAbruptly).toBe(true)
      expect(avAfter?.details.mainProcessDiedAbruptly).toBeUndefined()
      expect(bpAfter?.details.mainProcessDiedAbruptly).toBeUndefined()

      const diagnosticText = await reopened.formatDiagnosticText(exit143.id)
      expect(diagnosticText).toContain(
        'Signature: crashed | 0x0000008f | concurrent-process-deaths | whole-app-abrupt-exit'
      )
    })

    it('keeps survival, quit, session-end, and recovery guards for exit 143', async () => {
      const survivedDetails = { mainProcessSurvived: true }
      const survived = await recordWindowsRendererExit(
        store,
        'crashed',
        143,
        'span-survived',
        survivedDetails
      )
      await fs.writeFile(
        tracePath,
        [
          traceCrumb('previous'),
          traceProcessGone('previous', 'span-survived'),
          traceCrumb(currentLaunch)
        ].join('')
      )
      expect(await store.listRecent()).toEqual([survived])

      async function expectGuardBlocksAbruptExit(guardCrumb: string): Promise<void> {
        const guardDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-abrupt-guard-'))
        dirs.push(guardDir)
        const guardTrace = path.join(guardDir, 'logs', 'main.trace.ndjson')
        await fs.mkdir(path.dirname(guardTrace))
        const guardStore = CrashReportStore.fromUserData(guardDir)
        const report = await recordWindowsRendererExit(
          guardStore,
          'crashed',
          143,
          `span-${guardCrumb}`
        )
        await fs.writeFile(
          guardTrace,
          [
            traceCrumb('previous'),
            traceProcessGone('previous', `span-${guardCrumb}`),
            traceCrumb('previous', guardCrumb),
            traceCrumb(currentLaunch)
          ].join('')
        )
        expect(await guardStore.listRecent()).toEqual([report])
      }

      await Promise.all([
        expectGuardBlocksAbruptExit('main_process_quit_committed'),
        expectGuardBlocksAbruptExit('system_session_end'),
        expectGuardBlocksAbruptExit('renderer_recovery_reload_loaded')
      ])
    })

    it('limits abrupt-exit candidates to Windows exit 143 and killed exit 1', () => {
      function check(
        platform: NodeJS.Platform,
        source: string,
        reason: string,
        exitCode: number
      ): boolean {
        return isWindowsAbruptExitCandidate(platform, { source, reason, exitCode })
      }

      expect(check('win32', 'renderer', 'crashed', 143)).toBe(true)
      expect(check('win32', 'renderer', 'killed', 1)).toBe(true)
      expect(check('win32', 'renderer', 'crashed', -1073741819)).toBe(false)
      expect(check('win32', 'renderer', 'crashed', -2147483645)).toBe(false)
      expect(check('win32', 'child', 'crashed', 143)).toBe(false)
      expect(check('linux', 'renderer', 'crashed', 143)).toBe(false)
      expect(
        shouldRecordProcessGoneCrash({
          platform: 'win32',
          source: 'renderer',
          processType: 'renderer',
          reason: 'crashed',
          exitCode: 143,
          expectedTeardown: 'none'
        })
      ).toBe(true)
    })
  })
})
