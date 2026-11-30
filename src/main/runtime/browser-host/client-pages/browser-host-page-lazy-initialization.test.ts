import { describe, expect, it, vi } from 'vitest'
import {
  BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
  BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY,
  type BrowserClientHostCommandEvent
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { BrowserClientHostCommandDispatcher } from '../../../browser/client-hosts/commands/browser-client-host-command-dispatcher'
import { assertBrowserHostPageCommandAdmission } from '../commands/browser-host-page-command-admission'
import { BrowserHostCommandLedger } from '../commands/browser-host-command-ledger'
import { BrowserExecutionHostGrantRegistry } from '../leases/browser-execution-host-grant-registry'
import { createBrowserHostFence } from '../leases/browser-host-lease-fence'
import type { BrowserHostLease, BrowserHostLeaseState } from '../leases/browser-host-lease-records'
import { BrowserHostPagePlacementRegistry } from '../reconciliation/browser-host-page-placement'
import { admitInitialization } from './browser-host-page-initialization-admission'
import type {
  Initialization,
  InitializationRecord
} from './browser-host-page-initialization-records'
import {
  runInitializationTransaction,
  type InitializationTransactionAuthority
} from './browser-host-page-initialization-transaction'
import { createCommand } from '../../../browser/client-pages/execution/browser-client-page-command-executor-test-harness'

function makeLease(hostCapabilities: readonly string[]): BrowserHostLease {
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
  }
}

function makeLeaseState(
  hostCapabilities: readonly string[],
  issued?: BrowserClientHostCommandEvent['command'][]
): BrowserHostLeaseState {
  const lease = makeLease(hostCapabilities)
  const commandLedger = new BrowserHostCommandLedger({ authority: lease })
  if (issued) {
    commandLedger.attach((event) => {
      issued.push(event.command)
      queueMicrotask(() => {
        commandLedger.settle({
          authorityRuntimeId: event.authorityRuntimeId,
          authorityEpoch: event.authorityEpoch,
          browserHostClientId: event.browserHostClientId,
          browserHostGeneration: event.browserHostGeneration,
          pageCommandProtocolVersion: event.pageCommandProtocolVersion,
          pageReconciliationProtocolVersion: event.pageReconciliationProtocolVersion,
          commandId: event.commandId,
          browserPageId: event.browserPageId,
          pageHostGeneration: event.pageHostGeneration,
          commandSequence: event.commandSequence,
          result:
            event.command.type === 'navigate'
              ? { status: 'completed', value: 'https://example.com/' }
              : { status: 'completed' }
        })
      })
    })
  }
  return {
    token: Symbol('lease'),
    connectionToken: Symbol('conn'),
    connectionFence: createBrowserHostFence(),
    lease,
    status: 'active',
    fence: createBrowserHostFence(),
    routes: new Set(),
    executionHostGrants: new BrowserExecutionHostGrantRegistry(),
    commandLedger
  }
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
    const runFor = async (hostCapabilities: readonly string[], deferred?: boolean) => {
      const state = makeLeaseState(hostCapabilities, issued)
      const placements = new BrowserHostPagePlacementRegistry(state.lease)
      const reservation = placements.reserveNewClientPage('page-1', state.lease)
      const record: InitializationRecord = {
        browserPageId: 'page-1',
        browserProfileId: 'default',
        workspaceId: 'ws-1',
        expected: reservation.placement,
        pairedDeviceId: state.lease.pairedDeviceId,
        browserHostClientId: state.lease.browserHostClientId,
        closed: false,
        authorityRetired: false
      }
      const operation: Initialization = {
        phase: 'create',
        detached: false,
        running: true,
        executing: true,
        executionHostKey: 'host-a',
        controller: new AbortController(),
        record,
        admission: {
          state,
          connectionToken: state.connectionToken,
          reservation,
          removeAbort: () => {},
          input: {
            browserPageId: 'page-1',
            browserProfileId: 'default',
            workspaceId: 'ws-1',
            expected: reservation.placement,
            url: 'https://example.com/',
            ...(deferred === undefined ? {} : { deferred }),
            isCurrent: () => true,
            resolveExecutionHostKey: async () => 'host-a',
            publish: () => {}
          }
        }
      }
      const authority: InitializationTransactionAuthority = {
        placements,
        grants: new Map(),
        retirePlacement: () => {},
        current: () => {}
      }
      await runInitializationTransaction(operation, authority)
    }

    await runFor(
      [
        'webview',
        BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
        BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY
      ],
      true
    )
    expect(issued[0]).toMatchObject({ type: 'createPage', deferred: true })

    issued.length = 0
    await runFor(['webview', BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY], true)
    expect(issued[0]).toMatchObject({ type: 'createPage' })
    expect('deferred' in issued[0]!).toBe(false)
  })

  it('preserves eager intent across reconnect when recovery re-admits with deferred: true', () => {
    const state = makeLeaseState([
      'webview',
      BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
      BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY
    ])
    const placements = new BrowserHostPagePlacementRegistry(state.lease)
    const placement = {
      kind: 'client' as const,
      browserHostClientId: 'client-a',
      browserHostGeneration: 1,
      pageHostGeneration: 1
    }
    const oldToken = Symbol('old-conn')
    const records = new Map<string, InitializationRecord>()
    const existingRecord: InitializationRecord = {
      browserPageId: 'page-1',
      browserProfileId: 'default',
      workspaceId: 'ws-1',
      expected: placement,
      pairedDeviceId: 'device-a',
      browserHostClientId: 'client-a',
      closed: false,
      authorityRetired: false
    }
    existingRecord.operation = {
      detached: false,
      running: true,
      executing: true,
      phase: 'create',
      controller: new AbortController(),
      record: existingRecord,
      admission: {
        state,
        connectionToken: oldToken,
        removeAbort: () => {},
        input: {
          browserPageId: 'page-1',
          browserProfileId: 'default',
          workspaceId: 'ws-1',
          expected: placement,
          url: 'https://user-submitted.example/',
          deferred: undefined,
          isCurrent: () => true,
          resolveExecutionHostKey: async () => 'host-a',
          publish: () => {}
        }
      }
    }
    records.set('page-1', existingRecord)

    let enqueuedDeferred: boolean | undefined = true
    let enqueuedUrl = ''
    admitInitialization(
      {
        records,
        removeRecord: () => {},
        placements,
        join: () => {},
        requireState: () => {},
        observer: (leaseState, input) => ({
          state: leaseState,
          connectionToken: leaseState.connectionToken,
          input,
          removeAbort: () => {}
        }),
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
