import { describe, expect, it, vi } from 'vitest'
import type { QuitAndInstallAdmission } from '../../../shared/updater/update-status-types'
import { ORCA_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT } from '../../../shared/updater/updater-renderer-events'
import { prepareAndInvokeUpdaterInstall } from './renderer-restart-wiring'

const accepted: QuitAndInstallAdmission = { accepted: true }

describe('prepareAndInvokeUpdaterInstall', () => {
  // Preparation dispatches restart events synchronously; a listener that asks to install again
  // must join the request in flight, or the app would prepare and install twice.
  it('runs one install when a restart listener re-enters synchronously', async () => {
    const window = new EventTarget()
    const relay = { markPrepared: vi.fn(), abort: vi.fn() }
    const invoke = vi.fn(async () => accepted)
    const install = (): Promise<QuitAndInstallAdmission> =>
      prepareAndInvokeUpdaterInstall(window, relay, invoke, async () => {})

    let reentered: Promise<QuitAndInstallAdmission> | undefined
    window.addEventListener(ORCA_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT, () => {
      reentered ??= install()
    })

    const first = install()
    expect(reentered).toBe(first)
    await expect(first).resolves.toEqual(accepted)

    expect(invoke).toHaveBeenCalledTimes(1)
    expect(relay.markPrepared).toHaveBeenCalledTimes(1)
    expect(relay.abort).not.toHaveBeenCalled()
  })

  // A failed install must be gone before its callers hear about it, or a retry in .catch would
  // join the settled failure instead of trying again.
  it('starts a new install when a rejected install is retried inside .catch', async () => {
    const window = new EventTarget()
    const relay = { markPrepared: vi.fn(), abort: vi.fn() }
    const invoke = vi
      .fn<() => Promise<QuitAndInstallAdmission>>()
      .mockRejectedValueOnce(new Error('install failed'))
      .mockResolvedValueOnce(accepted)
    const install = (): Promise<QuitAndInstallAdmission> =>
      prepareAndInvokeUpdaterInstall(window, relay, invoke, async () => {})

    await expect(install().catch(() => install())).resolves.toEqual(accepted)

    expect(invoke).toHaveBeenCalledTimes(2)
    expect(relay.abort).toHaveBeenCalledTimes(1)
  })

  it.each(['busy', 'team-policy', 'unsupported-install', 'version-mismatch'] as const)(
    'returns a %s refusal and releases the prepared renderer',
    async (reason) => {
      const relay = { markPrepared: vi.fn(), abort: vi.fn() }
      const refused: QuitAndInstallAdmission = { accepted: false, reason }

      await expect(
        prepareAndInvokeUpdaterInstall(
          new EventTarget(),
          relay,
          async () => refused,
          async () => {}
        )
      ).resolves.toEqual(refused)

      expect(relay.abort).toHaveBeenCalledTimes(1)
    }
  )

  // An install main already admitted is closing windows; aborting would re-arm unload vetoes.
  it('keeps the renderer prepared when main defers to an install it already admitted', async () => {
    const relay = { markPrepared: vi.fn(), abort: vi.fn() }
    const deferred: QuitAndInstallAdmission = { accepted: true, deferred: true }

    await expect(
      prepareAndInvokeUpdaterInstall(
        new EventTarget(),
        relay,
        async () => deferred,
        async () => {}
      )
    ).resolves.toEqual(deferred)

    expect(relay.abort).not.toHaveBeenCalled()
  })
})
