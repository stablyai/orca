import { describe, expect, it, vi } from 'vitest'
import {
  createCommand,
  createHarness
} from '../execution/browser-client-page-command-executor-test-harness'
import { createFreedPageFromRestore } from './browser-client-page-freed-record'
import { BrowserClientPageMemorySaver } from './browser-client-page-memory-saver'

describe('freed client page history', () => {
  it('restores a freed page with its history, but never carries it into another profile', async () => {
    const history = {
      entries: [
        { url: 'https://example.com/a', title: 'A', pageState: 'state-a' },
        { url: 'https://example.com/restored', title: 'B', pageState: 'typed-secret' }
      ],
      index: 1
    }
    const wake = async (switchFirst: boolean) => {
      const { dependencies, renderer } = createHarness()
      const saver = new BrowserClientPageMemorySaver({
        pages: new Map(),
        creatingPages: new Map(),
        deferredPages: new Map(),
        failedPages: new Map(),
        maxPages: () => 8,
        dependencies: {
          ...dependencies,
          guestBinding: { ...dependencies.guestBinding, bindReplacement: vi.fn() }
        },
        authority: () => dependencies,
        isSettled: () => true,
        assertAvailable: () => {},
        retireSupersededExecutionHostPages: async () => {},
        cleanupPage: async () => {}
      })
      saver.admitDeferred('page-a', {
        ...createFreedPageFromRestore({
          ...createCommand('createPage'),
          command: {
            type: 'restorePage',
            browserProfileId: 'profile-a',
            executionHostKey: 'execution-host-a',
            url: 'https://example.com/restored'
          }
        }),
        history
      })
      if (switchFirst) {
        await saver.executeCommand(
          {
            ...createCommand('createPage'),
            command: {
              type: 'switchProfile',
              nextPageHostGeneration: 8,
              profile: { id: 'profile-work', scope: 'isolated', label: 'Work' }
            }
          },
          new AbortController().signal,
          async () => {}
        )
      }
      await expect(saver.wake('page-a')).resolves.toBe(true)
      const { navigateGuest } = dependencies.routeWebContents
      await vi.waitFor(() => expect(navigateGuest).toHaveBeenCalledTimes(1))
      return { mount: renderer.mountPage.mock.calls[0], navigate: navigateGuest.mock.calls[0] }
    }

    const restored = await wake(false)
    expect(restored.mount).toContainEqual(expect.objectContaining({ restoresHistory: true }))
    expect(restored.navigate).toContain(history)

    const switched = await wake(true)
    expect(switched.mount).toContainEqual(expect.objectContaining({ restoresHistory: false }))
    expect(JSON.stringify(switched)).not.toContain('typed-secret')
  })
})
