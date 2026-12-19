// @orca-isolated-worker -- vi.mock stands in for the wake, which met an interrupted activation.
// A wake whose recovery relaunch the slot guard refused for good rethrows that typed refusal, so
// the reconnect ladder stops on it instead of retrying a plain error.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcadLaunchBlockedError } from '../../managed-server/activation/orcad-launch-blocked'
import type { OrcadSlotOptions } from '../../managed-server/activation/orcad-recovery-slot'
import { wakeAlreadyActiveOrcad } from '../../managed-server/lifecycle/orcad-already-active-wake'
import { retryableConnectFailure } from '../host-lifecycle/wsl-host-connect-failure'
import { deployWslOrcadWithOneFence } from './wsl-orcad-one-fence-deploy'

const wake = vi.hoisted((): { result: object } => ({ result: {} }))
vi.mock('../../managed-server/lifecycle/orcad-managed-wake', () => ({
  wakeStoppedManagedOrcad: async () => wake.result,
  wakeExpectedOrcadUnderOneFence: async () => wake.result
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked wake never reads the slot.
const slot = {} as OrcadSlotOptions
const lasting = new OrcadLaunchBlockedError('S2', false, { context: 'recovery' })

function refused(launchBlocked?: OrcadLaunchBlockedError): object {
  return { outcome: 'recovery-refused', reason: lasting.message, launchBlocked }
}

type OneFenceInputs = Parameters<typeof deployWslOrcadWithOneFence>
/** An already-active deploy under an open fence, so the one-fence wake runs. */
function oneFenceInputs(): [OneFenceInputs[1], OneFenceInputs[2]] {
  const already = { outcome: 'already-active', fullVersion: '0.1.0+aa01' }
  const record = { active: '0.1.0+aa01' }
  return [
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the one-fence path reads only outcome and fullVersion.
    async () => already as Awaited<ReturnType<OneFenceInputs[1]>>,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked wake never reads the record.
    { preRead: { record: record as never, fenceOpen: true } }
  ]
}

afterEach(() => {
  wake.result = {}
})

describe('a wake whose recovery the slot guard refused', () => {
  it('rethrows the typed refusal from an already-active wake', async () => {
    wake.result = refused(lasting)
    const error = await wakeAlreadyActiveOrcad(slot).catch((caught: unknown) => caught)
    expect(error).toBe(lasting)
    expect(retryableConnectFailure('Ubuntu', error)).toBe(lasting)
  })

  it('rethrows the typed refusal from a same-version one-fence deploy', async () => {
    wake.result = refused(lasting)
    const [deploy, hinted] = oneFenceInputs()
    const error = await deployWslOrcadWithOneFence(slot, deploy, hinted).catch(
      (caught: unknown) => caught
    )
    expect(error).toBe(lasting)
  })

  it('keeps any other recovery refusal a plain error with its reason', async () => {
    wake.result = refused()
    await expect(wakeAlreadyActiveOrcad(slot)).rejects.toThrow(lasting.message)
    await expect(wakeAlreadyActiveOrcad(slot)).rejects.not.toBeInstanceOf(OrcadLaunchBlockedError)
  })
})
