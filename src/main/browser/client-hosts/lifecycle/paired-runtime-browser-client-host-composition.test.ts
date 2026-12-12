import { describe, expect, it } from 'vitest'
import type {
  BrowserClientHostCommandEvent,
  BrowserClientHostedPageInventory
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserClientAutomationResult } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { PairedRuntimeBrowserClientHostComposition } from './paired-runtime-browser-client-host-composition'

const authority = {
  authorityRuntimeId: 'runtime-a',
  authorityEpoch: 'epoch-a',
  browserHostClientId: 'client-a',
  browserHostGeneration: 1,
  pageCommandProtocolVersion: 1 as const
}

const createPageCommand: BrowserClientHostCommandEvent = {
  type: 'command',
  ...authority,
  browserPageId: 'page-a',
  pageHostGeneration: 1,
  commandSequence: 1,
  commandId: 'page-a-1',
  command: {
    type: 'createPage',
    browserProfileId: 'profile-a',
    executionHostKey: 'local',
    initialUrl: 'https://example.com'
  }
}

function createComposition() {
  const inventory: BrowserClientHostedPageInventory[] = []
  const settled: string[] = []
  let finishCommand = (_result: BrowserClientAutomationResult): void => {}
  let handler:
    | ((event: BrowserClientHostCommandEvent, signal: AbortSignal) => Promise<unknown>)
    | null = null
  const composition = new PairedRuntimeBrowserClientHostComposition({
    onActivitySettled: () => settled.push('settled'),
    initialInput: {
      authorityConnectionIdentity: 'connection-a',
      pairingAuthorityConnectionIdentity: 'pairing-a',
      legacyAuthorityConnectionIdentity: 'legacy-a'
    },
    createRoutes: () => ({
      retain: () => Promise.reject(new Error('unused')),
      suspend: () => undefined,
      reconnect: async () => undefined,
      retire: async () => undefined,
      close: async () => undefined
    }),
    createExecutor: () => ({
      handle: () =>
        new Promise<BrowserClientAutomationResult>((resolve) => {
          finishCommand = resolve
        }),
      retirePage: async () => true,
      hasUnresolvedPage: () => false,
      hostsPage: () => inventory.length > 0,
      snapshotPageInventory: () => inventory,
      beginAuthorityTransition: () => undefined,
      completeAuthorityTransition: () => undefined,
      fenceNavigation: () => undefined,
      close: async () => undefined
    }),
    createHost: (_input, callbacks) => {
      handler = callbacks.handler
      return {
        start: async () => authority,
        retirePage: async () => true,
        forgetPage: () => true,
        whenHandlersSettled: async () => undefined,
        refreshPageInventory: async () => undefined,
        close: async () => true
      }
    }
  })
  return {
    composition,
    inventory,
    settled,
    runCommand: () => handler!(createPageCommand, new AbortController().signal),
    finishCommand: () => finishCommand({ status: 'completed' })
  }
}

describe('PairedRuntimeBrowserClientHostComposition idleness', () => {
  it('is idle only while it hosts no page and runs no command', async () => {
    const { composition, inventory, settled, runCommand, finishCommand } = createComposition()
    await composition.start()
    expect(composition.isIdle()).toBe(true)

    // A page creation in flight has no inventory yet; its lease must stay.
    const command = runCommand()
    await Promise.resolve()
    expect(composition.isIdle()).toBe(false)
    expect(settled).toEqual([])
    finishCommand()
    await command
    expect(composition.isIdle()).toBe(true)
    // The registry restarts the idle clock from here.
    expect(settled).toEqual(['settled'])

    inventory.push({
      ...authority,
      browserPageId: 'page-a',
      pageHostGeneration: 1,
      browserProfileId: 'profile-a',
      executionHostKey: 'local',
      state: 'active'
    })
    expect(composition.isIdle()).toBe(false)
  })

  it('is never idle once closed, so a release cannot close it twice', async () => {
    const { composition } = createComposition()
    await composition.start()
    await composition.close()
    expect(composition.isIdle()).toBe(false)
  })
})
