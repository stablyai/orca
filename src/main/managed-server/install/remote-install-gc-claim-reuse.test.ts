// A slot that GC is claiming must never read as reusable, whether the claim lands before the
// pre-lock reuse probes or between a zero-wait sweep's claim probe and its lock creation.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadHostTransport } from './orcad-host-transport'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'
import type * as RecordedProbe from './orcad-remote-node-runtime-recorded-probe'
import { REMOTE_NODE_RUNTIME_READY } from './orcad-remote-node-runtime-report'
import {
  acquireInstallLockOrReuse,
  checkCachedSlotReuseBeforeLock,
  checkCompleteSlotReuseBeforeLock,
  type InstallOrcadBundleOptions
} from './orcad-remote-stage-reuse'
import { relayGcClaimPath } from './remote-install-gc-claim'
import { ORCAD_INSTALL_MODEL, RELAY_INSTALL_MODEL } from './remote-install-model'

vi.mock('./orcad-remote-node-runtime-recorded-probe', async (importOriginal) => ({
  ...(await importOriginal<typeof RecordedProbe>()),
  // The pinned runtime reads as cached, so only the slot half of the combined probe decides.
  recordedRemoteNodeRuntimeProbeCommand: () => `echo ${REMOTE_NODE_RUNTIME_READY}`
}))

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const host = getRemoteHostPlatform('linux-x64')
const target = 'linux-x64-glibc' as const
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A complete slot dir holding `files`, and the path GC would claim it at. */
function completeSlot(files: readonly string[]): { slot: string; claim: string } {
  const root = mkdtempSync(join(tmpdir(), 'gc-claim-reuse-'))
  dirs.push(root)
  const slot = join(root, 'orcad-1.0.0')
  for (const file of files) {
    mkdirSync(join(slot, file, '..'), { recursive: true })
    writeFileSync(join(slot, file), '')
  }
  return { slot, claim: relayGcClaimPath(slot) }
}

describeOnPosix('pre-lock reuse with a held cleanup claim', () => {
  const relayFiles = [
    ...RELAY_INSTALL_MODEL.requiredArtifacts(host),
    RELAY_INSTALL_MODEL.installCompleteFilename
  ]
  const completeCheck = (slot: string) =>
    checkCompleteSlotReuseBeforeLock({
      conn: createLocalOrcadHostTransport(),
      host,
      remoteDir: slot,
      installModel: RELAY_INSTALL_MODEL,
      isLocalSlot: false
    })

  it('falls through to the lock path from the complete-slot probe', async () => {
    const { slot, claim } = completeSlot(relayFiles)
    await expect(completeCheck(slot)).resolves.toBe('reused')
    mkdirSync(claim)
    await expect(completeCheck(slot)).resolves.toBe('install')
  })

  it('falls through to the lock path from the cached-slot probe', async () => {
    const { slot, claim } = completeSlot([
      ...ORCAD_INSTALL_MODEL.requiredArtifacts(host, target),
      ORCAD_INSTALL_MODEL.installCompleteFilename
    ])
    // A remote slot: the local transport's cleanup hook would skip the cached fast path.
    const conn: OrcadHostTransport = Object.create(createLocalOrcadHostTransport(), {
      cleanupTransport: { value: undefined }
    })
    const options: InstallOrcadBundleOptions = {
      conn,
      host,
      target,
      localOrcadDir: slot,
      nodeRuntimeArchive: () => Promise.reject(new Error('a cached slot needs no runtime archive')),
      recordedNodeRuntimeProbe: true
    }
    const cachedCheck = () => checkCachedSlotReuseBeforeLock(options, slot, false)
    await expect(cachedCheck()).resolves.toBe('reused')
    mkdirSync(claim)
    await expect(cachedCheck()).resolves.toBe('continue')
  })
})

describeOnPosix('zero-wait sweep that loses its recheck to a cleanup claim', () => {
  it('takes the full lock wait instead of reusing the slot or failing', async () => {
    const { slot, claim } = completeSlot([
      ...RELAY_INSTALL_MODEL.requiredArtifacts(host),
      RELAY_INSTALL_MODEL.installCompleteFilename
    ])
    const lockDir = join(slot, RELAY_INSTALL_LOCK_NAME)
    const base = createLocalOrcadHostTransport()
    let claimed = false
    let claimProbes = 0
    // GC claims the slot right after the sweep creates its lock (so the under-lock recheck loses),
    // then finishes before the full wait probes the claim again.
    const conn: OrcadHostTransport = Object.create(base, {
      exec: {
        value: async (command: string, options?: object) => {
          if (command.includes(claim) && command.includes('LOCKED') && ++claimProbes === 3) {
            rmSync(claim, { recursive: true })
          }
          const channel = await base.exec(command, options)
          // Registered before the caller's own close listener, so the claim exists by the time
          // the lock-creation result is read.
          channel.once('close', () => {
            if (!claimed && existsSync(lockDir)) {
              claimed = true
              mkdirSync(claim)
            }
          })
          return channel
        }
      },
      execWithClosedStdin: { value: undefined }
    })

    await expect(
      acquireInstallLockOrReuse({
        conn,
        probeConn: conn,
        remoteDir: slot,
        host,
        installModel: RELAY_INSTALL_MODEL,
        lockOptions: {},
        reuseOnlySweep: true,
        onLockState: () => {}
      })
    ).resolves.toBe('acquired-for-install')
    expect(claimProbes).toBe(4)
    expect(existsSync(lockDir)).toBe(true)
  })
})
