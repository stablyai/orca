import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { LanguageServerWorkspaceWatch } from './lsp-workspace-watch'

describe('LanguageServerWorkspaceWatch', () => {
  it('allows a replacement subscription while live and prevents restarting after disposal', async () => {
    const root = join(tmpdir(), 'orca-language-navigation-watch')
    const method = 'workspace/didChangeWatchedFiles'
    const subscriptions: AbortSignal[] = []
    const watch = new LanguageServerWorkspaceWatch(
      root,
      () => {},
      (error) => {
        throw error
      },
      async (_root, _update, _fail, signal) => {
        subscriptions.push(signal)
        return async () => {}
      }
    )
    const registration = {
      registrations: [
        { id: 'typescript', method, registerOptions: { watchers: [{ globPattern: '**/*.ts' }] } }
      ]
    }
    await watch.register(registration)
    watch.unregister({ unregisterations: [{ id: 'typescript', method }] })
    await watch.register(registration)
    const closing = watch.dispose()
    await expect(watch.register(registration)).rejects.toThrow('Language server watch is closed')
    await closing
    expect(subscriptions.map((signal) => signal.aborted)).toEqual([true, true])
  })
})
