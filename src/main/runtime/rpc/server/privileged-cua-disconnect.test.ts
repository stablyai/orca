import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { runProcess } from '@orca/process-host'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ComputerPrivilegedRunParams } from '#shared/rpc-contract/computer/computer-params'
import { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod } from '../core'
import { readRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { openFramedSession } from './runtime-rpc-test-harness'

describe.skipIf(process.platform !== 'darwin')(
  'privileged CUA transport and native admission',
  () => {
    // Real native process startup, RPC disconnect and lock release need a bounded integration deadline.
    it('kills a pending native child and releases exclusive admission on RPC disconnect', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'orca-cua-disconnect-'))
      const probe = resolve('native/computer-use-macos/.build/debug/AdmissionProbe')
      const lockDirectory = join(directory, 'admission')
      const ready = Promise.withResolvers<void>(),
        completed = Promise.withResolvers<void>()
      let childResult: Awaited<ReturnType<typeof runProcess>> | undefined
      const runtime = new OrcaRuntimeService()
      const server = new OrcaRuntimeRpcServer({
        runtime,
        userDataPath: directory,
        methods: [
          defineMethod({
            name: 'computer.privilegedRun',
            params: ComputerPrivilegedRunParams,
            permission: 'desktop-control',
            share: 'not-shared',
            callers: { phone: 'refused', teammate: 'refused' },
            handler: async (_params, context) => {
              try {
                childResult = await runProcess({
                  program: probe,
                  args: ['privileged', lockDirectory, 'hold'],
                  signal: context.signal,
                  timeoutMs: 5000,
                  onStderr: () => ready.resolve()
                })
                return { code: 'cancelled' }
              } finally {
                completed.resolve()
              }
            }
          })
        ]
      })
      try {
        await server.start()
        const metadata = readRuntimeMetadata(directory)!
        const session = openFramedSession(metadata.transports[0]!.endpoint, {
          id: 'cua-disconnect',
          authToken: metadata.authToken,
          method: 'computer.privilegedRun',
          params: { pane: 'accessibility' }
        })
        await ready.promise
        const blocked = await runProcess({
          program: probe,
          args: ['normal', lockDirectory],
          timeoutMs: 1000
        })
        expect(blocked.code).toBe(2)
        session.socket.destroy()
        await completed.promise
        expect(childResult?.timedOut).toBe(false)
        expect(childResult?.signal).toBe('SIGTERM')
        const released = await runProcess({
          program: probe,
          args: ['normal', lockDirectory],
          input: '\n',
          timeoutMs: 1000
        })
        expect(released.code).toBe(0)
      } finally {
        await server.stop()
        rmSync(directory, { recursive: true, force: true })
      }
    }, 10_000)
  }
)
