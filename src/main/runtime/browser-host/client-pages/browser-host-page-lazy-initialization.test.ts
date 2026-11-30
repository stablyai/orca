import { describe, expect, it, vi } from 'vitest'
import {
  BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
  BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY,
  type BrowserClientHostCommandEvent
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { BrowserClientHostCommandDispatcher } from '../../../browser/client-hosts/commands/browser-client-host-command-dispatcher'
import { assertBrowserHostPageCommandAdmission } from '../commands/browser-host-page-command-admission'
import type { BrowserHostLease, BrowserHostLeaseState } from '../leases/browser-host-lease-records'
import { admitInitialization } from './browser-host-page-initialization-admission'
import type { InitializationRecord } from './browser-host-page-initialization-records'
import { runInitializationTransaction } from './browser-host-page-initialization-transaction'
import { createCommand } from '../../../browser/client-pages/execution/browser-client-page-command-executor-test-harness'

function makeLease(hostCapabilities: string[]): BrowserHostLease {
  return {
    authorityRuntimeId: 'runtime-a',
    authorityEpoch: 'epoch-a',
    browserHostClientId: 'client-a',
    browserHostGeneration: 1,
    pairedDeviceId: 'device-a',
    connectionId: 'conn-1',
    hostCapabilities,
    pageCommandProtocolVersion: 1,
    pageInventoryProtocolVersion: 1,
    leaseReconnectProtocolVersion: 1,
    pageReconciliationProtocolVersion: 1
  } as BrowserHostLease
}

describe('lazy page initialization protocol and admission', () => {
  it('gates createPage.deferred on both initialization and lazy capabilities', () => {
    const command: BrowserClientHostCommandEvent['command'] = {
      type: 'createPage',
      browserProfileId: 'default',
      executionHostKey: 'host-a',
      initialUrl: 'https://example.com',
      deferred: true
    }
    expect(() =>
      assertBrowserHostPageCommandAdmission(
        makeLease(['webview', BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY]),
        command,
        () => {}
      )
    ).toThrow('browser_host_page_lazy_initialization_unsupported')

    expect(() =>
      assertBrowserHostPageCommandAdmission(
        makeLease([
          'webview',
          BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
          BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY
        ]),
        command,
        () => {}
      )
    ).not.toThrow()
  })

  it('sends deferred: true in runInitializationTransaction only when requested and supported', async () => {
    const issued: BrowserClientHostCommandEvent['command'][] = []
    const makeOperation = (hostCapabilities: string[], deferred?: boolean) => {
      const state = {
        lease: makeLease(hostCapabilities),
        connectionToken: Symbol('conn'),
        executionHostGrants: {
          retain: () => ({ release: () => {} }),
          require: () => {}
        },
        commandLedger: {
          issue: (input: { command: BrowserClientHostCommandEvent['command'] }) => {
            issued.push(input.command)
            return {
              result: Promise.resolve(
                input.command.type === 'navigate'
                  ? { status: 'completed' as const, value: 'https://example.com/' }
                  : { status: 'completed' as const }
              )
            }
          }
        }
      } as unknown as BrowserHostLeaseState
      const placement = {
        kind: 'client' as const,
        browserHostClientId: 'client-a',
        browserHostGeneration: 1,
        pageHostGeneration: 2
      }
      return {
        phase: 'create' as const,
        detached: false,
        running: true,
        executing: true,
        executionHostKey: 'host-a',
        controller: new AbortController(),
        record: {
          browserPageId: 'page-1',
          closed: false,
          expected: placement
        },
        admission: {
          state,
          connectionToken: state.connectionToken,
          reservation: { placement },
          input: {
            browserPageId: 'page-1',
            browserProfileId: 'default',
            workspaceId: 'ws-1',
            expected: placement,
            url: 'https://example.com/',
            ...(deferred === undefined ? {} : { deferred }),
            isCurrent: () => true,
            resolveExecutionHostKey: async () => 'host-a',
            publish: () => {}
          }
        }
      }
    }

    const authority = {
      placements: {
        getPlacement: () => undefined,
        commitClientPageReservation: (r: { placement: unknown }) => r.placement,
        cancelClientPageReservation: () => {},
        beginPageRetirement: () => ({}),
        completePageRetirement: () => true
      },
      grants: new Map(),
      retirePlacement: () => {},
      current: () => {}
    }

    await runInitializationTransaction(
      makeOperation(
        [
          'webview',
          BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
          BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY
        ],
        true
      ) as never,
      authority as never
    )
    expect(issued[0]).toMatchObject({ type: 'createPage', deferred: true })

    issued.length = 0
    await runInitializationTransaction(
      makeOperation(['webview', BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY], true) as never,
      authority as never
    )
    expect(issued[0]).toMatchObject({ type: 'createPage' })
    expect('deferred' in issued[0]!).toBe(false)
  })

  it('preserves eager intent across reconnect when recovery re-admits with deferred: true', () => {
    const placement = {
      kind: 'client' as const,
      browserHostClientId: 'client-a',
      browserHostGeneration: 1,
      pageHostGeneration: 1
    }
    const oldToken = Symbol('old-conn')
    const newToken = Symbol('new-conn')
    const state = {
      lease: makeLease([
        'webview',
        BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
        BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY
      ]),
      connectionToken: newToken
    } as unknown as BrowserHostLeaseState

    const records = new Map<string, InitializationRecord>()
    const existingRecord = {
      browserPageId: 'page-1',
      browserProfileId: 'default',
      workspaceId: 'ws-1',
      expected: placement,
      pairedDeviceId: 'device-a',
      browserHostClientId: 'client-a',
      closed: false,
      authorityRetired: false,
      operation: {
        detached: false,
        phase: 'create',
        controller: new AbortController(),
        admission: {
          state,
          connectionToken: oldToken,
          input: {
            browserPageId: 'page-1',
            browserProfileId: 'default',
            workspaceId: 'ws-1',
            expected: placement,
            url: 'https://user-submitted.example/',
            deferred: undefined,
            isCurrent: () => true
          }
        }
      }
    } as unknown as InitializationRecord
    records.set('page-1', existingRecord)

    let enqueuedDeferred: boolean | undefined = true
    let enqueuedUrl = ''
    admitInitialization(
      {
        records,
        removeRecord: () => {},
        placements: {
          reserveNewClientPage: () => ({ placement }),
          claimClientPageCleanup: () => () => {}
        } as never,
        join: () => {},
        requireState: () => {},
        observer: (_state, input) =>
          ({ state, connectionToken: newToken, input, removeAbort: () => {} }) as never,
        cancelOperation: () => {},
        releaseAdmission: () => {},
        enqueue: (_rec, admission) => {
          enqueuedDeferred = admission.input.deferred
          enqueuedUrl = admission.input.url
        },
        resume: () => {},
        startClosedCleanup: () => {}
      },
      state,
      {
        browserPageId: 'page-1',
        browserProfileId: 'default',
        workspaceId: 'ws-1',
        expected: placement,
        url: 'https://stale-saved.example/',
        deferred: true,
        isCurrent: () => true,
        resolveExecutionHostKey: async () => 'host-a',
        publish: () => {}
      }
    )

    expect(existingRecord.successor?.input.url).toBe('https://user-submitted.example/')
    expect(existingRecord.successor?.input.deferred).toBeUndefined()
    expect(enqueuedUrl).toBe('')
    expect(enqueuedDeferred).toBe(true)
  })

  it('rejects command replay when deferred flag differs', async () => {
    const base = createCommand('createPage', {
      command: {
        type: 'createPage',
        browserProfileId: 'profile-a',
        executionHostKey: 'execution-host-a',
        initialUrl: 'https://example.com/',
        deferred: true
      }
    })
    const dispatcher = new BrowserClientHostCommandDispatcher({
      authority: base,
      handler: vi.fn(async () => ({ status: 'completed' as const }))
    })
    await expect(dispatcher.dispatch(base)).resolves.toEqual({ status: 'completed' })

    const mismatch: BrowserClientHostCommandEvent = {
      ...base,
      command: {
        type: 'createPage',
        browserProfileId: 'profile-a',
        executionHostKey: 'execution-host-a',
        initialUrl: 'https://example.com/'
      }
    }
    expect(() => dispatcher.dispatch(mismatch)).toThrow('browser_host_command_sequence_conflict')
    await dispatcher.close()
  })
})
