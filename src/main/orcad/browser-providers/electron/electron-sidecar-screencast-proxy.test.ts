// Real Unix socket, sidecar RPC server, and Electron sidecar screencast proxy streaming round-trip.
import { Buffer } from 'node:buffer'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { acknowledgeBrowserScreencastFrame } from '../../../runtime/browser/screencast/browser-screencast-frame-credit'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import * as sidecarLaunch from '../../../runtime/rpc/callers/browser-engine-sidecar-launch'
import { defineMethod, defineStreamingMethod } from '../../../runtime/rpc/core'
import { OrcaRuntimeRpcServer } from '../../../runtime/rpc/server/runtime-rpc'
import { readRuntimeMetadata } from '../../../runtime/rpc/server/runtime-metadata'
import { proxyElectronSidecarScreencast } from './electron-sidecar-screencast-proxy'
import { ElectronSidecarTabRegistry } from './electron-sidecar-tab-registry'

const WORKSPACE_ID = folderWorkspaceKey('shared-ws')
const tempDirs: string[] = []
const stopServers: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  while (stopServers.length > 0) {
    await stopServers.pop()!().catch(() => {})
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('orcad sidecar screencast streaming over Unix socket', () => {
  it('streams frames, strips driverEvents, forwards inline acks on the stream socket, and aborts on stop', async () => {
    vi.spyOn(sidecarLaunch, 'isBrowserEngineSidecarLaunch').mockReturnValue(true)
    const dir = mkdtempSync(join(tmpdir(), 'orcad-sidecar-stream-'))
    tempDirs.push(dir)
    const sidecarRuntime = new OrcaRuntimeService(null)
    const receivedAcks: { subscriptionId: string; seq: number }[] = []
    let receivedScreencastParams: Record<string, unknown> | null = null
    let sidecarAborted = false
    const frameBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
    const methods = [
      defineStreamingMethod({
        name: 'browser.screencast',
        permission: 'workspace',
        share: 'not-shared',
        params: z.looseObject({ page: z.string(), format: z.enum(['jpeg', 'png']) }),
        handler: async (params, { sendBinary, signal }, emit) => {
          receivedScreencastParams = params
          emit({
            type: 'ready',
            subscriptionId: 'sidecar-sub-1',
            browserPageId: params.page,
            format: params.format,
            frameAck: true,
            tab: { browserPageId: params.page, url: 'http://localhost:3000/login', title: 'Login' }
          })
          sendBinary?.(frameBytes, { dropWhenBacklogged: true })
          emit({ type: 'pointer', cursor: 'pointer' })
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
              sidecarAborted = true
              resolve()
              return
            }
            signal?.addEventListener(
              'abort',
              () => {
                sidecarAborted = true
                resolve()
              },
              { once: true }
            )
          })
        }
      }),
      defineMethod({
        name: 'browser.screencast.ack',
        permission: 'workspace',
        share: 'not-shared',
        params: z.object({ subscriptionId: z.string(), seq: z.number().int() }),
        handler: async (params) => {
          receivedAcks.push(params)
          return { credited: true }
        }
      })
    ]
    const server = new OrcaRuntimeRpcServer({
      runtime: sidecarRuntime,
      userDataPath: dir,
      methods
    })
    await server.start()
    stopServers.push(() => server.stop())

    const metadata = readRuntimeMetadata(dir)!
    const tabs = new ElectronSidecarTabRegistry()
    const targetPage = tabs.register('sidecar-page-1', 'public-page-1', WORKSPACE_ID)
    const frames: Uint8Array[] = []
    const events: unknown[] = []
    const readyTabs: Record<string, unknown>[] = []
    let backloggedOnce = false

    const started = await proxyElectronSidecarScreencast({
      metadata,
      targetPage,
      tabs,
      params: {
        page: 'public-page-1',
        format: 'jpeg',
        binaryControl: true,
        driverEvents: 1,
        pagePrompts: 1
      },
      stream: {
        pairedDeviceId: 'teammate-device-1',
        sendBinary: (bytes) => {
          if (!backloggedOnce) {
            backloggedOnce = true
            return 'backlogged'
          }
          frames.push(bytes)
          return true
        },
        emit: (event) => events.push(event)
      },
      onReadyTab: (tab) => readyTabs.push(tab)
    })

    expect(started.ready.browserPageId).toBe('public-page-1')
    expect(started.ready.subscriptionId).toBe(started.subscriptionId)
    expect(receivedScreencastParams).not.toHaveProperty('driverEvents')
    expect(receivedScreencastParams).not.toHaveProperty('pagePrompts')
    expect(receivedScreencastParams).not.toHaveProperty('binaryControl')
    expect(readyTabs).toEqual([
      {
        browserPageId: 'public-page-1',
        url: 'http://localhost:3000/login',
        title: 'Login',
        worktreeId: WORKSPACE_ID
      }
    ])

    started.flushPendingFrame()
    started.startViewerEvents()
    await vi.waitFor(() => expect(frames).toHaveLength(1))
    expect(Buffer.from(frames[0]!)).toEqual(frameBytes)
    expect(events).toEqual([{ type: 'pointer', cursor: 'pointer' }])

    // Inline frame ack travels on the open stream socket and reaches the sidecar.
    expect(acknowledgeBrowserScreencastFrame(started.subscriptionId, 'teammate-device-1', 7)).toBe(
      true
    )
    await vi.waitFor(() =>
      expect(receivedAcks).toEqual([{ subscriptionId: 'sidecar-sub-1', seq: 7 }])
    )

    started.session.stop()
    await started.session.done
    await vi.waitFor(() => expect(sidecarAborted).toBe(true))
    expect(acknowledgeBrowserScreencastFrame(started.subscriptionId, 'teammate-device-1', 8)).toBe(
      false
    )
  })
})
