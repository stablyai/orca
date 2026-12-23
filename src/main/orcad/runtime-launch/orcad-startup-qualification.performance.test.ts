import type * as NodeFs from 'node:fs'
import { readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type * as ProcessHost from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NODE_RUNTIME_PIN } from '../../../shared/node-runtime/node-runtime-pin'
import { readOrcadArtifactIdentity } from '../artifact-slots/orcad-artifact-identity'
import {
  confirmBundledOrcadStartupQualified,
  preflightBundledOrcadStartup
} from './orcad-profile-preflight'
import {
  orcadStartupQualificationUnchangedBy,
  recordOrcadStartupQualification
} from './orcad-startup-qualification'
import { createQualifiableOrcadSlot } from './testing/qualifiable-orcad-slot-fixture'

const state = vi.hoisted(() => ({ slotDir: '', artifactReads: 0 }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    createReadStream(
      path: NodeFs.PathLike,
      options?: Parameters<typeof actual.createReadStream>[1]
    ) {
      if (state.slotDir && String(path).startsWith(state.slotDir)) {
        state.artifactReads += 1
      }
      return actual.createReadStream(path, options)
    }
  }
})

// The disposable startup child, standing in with the same full read of the installed bytes it does.
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async (spec: { args: string[] }) => ({
    code: 0,
    timedOut: false,
    outputTruncated: false,
    stderr: '',
    stdout: JSON.stringify({
      type: 'orca_profile_state_ready',
      nonce: spec.args.at(-1),
      runtime: 'node',
      runtimeVersion: NODE_RUNTIME_PIN.version,
      artifactVersion: await readOrcadArtifactIdentity(state.slotDir),
      sqliteVersion: '3.0.0',
      revision: 1
    })
  })
}))

const original = { script: process.argv[1], userData: process.env.ORCA_USER_DATA }
const aliases: string[] = []
afterEach(async () => {
  await Promise.all(aliases.splice(0).map((alias) => rm(alias, { force: true })))
  process.argv[1] = original.script
  process.env.ORCA_USER_DATA = original.userData
  if (original.userData === undefined) {
    delete process.env.ORCA_USER_DATA
  }
  state.slotDir = ''
})

function fullReadsSinceLast(artifactCount: number): number {
  const reads = state.artifactReads / artifactCount
  state.artifactReads = 0
  return reads
}

describe.skipIf(process.platform === 'win32')('startup qualification read contract', () => {
  it.each(['its own path', 'a symlink'] as const)(
    'reads the installed bytes once at staging and not again on unchanged launches (data root configured as %s)',
    async (configuredAs) => {
      const slot = await createQualifiableOrcadSlot()
      const count = slot.artifacts.length
      state.slotDir = slot.slotDir
      process.argv[1] = join(slot.slotDir, 'orcad-server.js')
      process.env.ORCA_USER_DATA = slot.userDataPath
      if (configuredAs === 'a symlink') {
        // The server still resolves its own slot through the link.
        process.env.ORCA_USER_DATA = `${slot.userDataPath}-alias`
        await symlink(slot.userDataPath, process.env.ORCA_USER_DATA)
        aliases.push(process.env.ORCA_USER_DATA)
      }

      // Staging: the candidate's own full check vouches for the slot it leaves behind.
      const staged = await orcadStartupQualificationUnchangedBy(slot.slotDir, slot.version, () =>
        readOrcadArtifactIdentity(slot.slotDir)
      )
      await recordOrcadStartupQualification(slot.slotDir, staged.key!)
      expect(fullReadsSinceLast(count)).toBe(1)

      // The cutover launch, then the next unchanged launch once the first reached readiness.
      await expect(preflightBundledOrcadStartup()).resolves.toBe(true)
      await confirmBundledOrcadStartupQualified()
      await expect(preflightBundledOrcadStartup()).resolves.toBe(true)
      expect(fullReadsSinceLast(count)).toBe(0)

      // That launch never reached readiness, so its consumed marker is not restored.
      await expect(preflightBundledOrcadStartup()).resolves.toBe(false)
      expect(fullReadsSinceLast(count)).toBe(1)
      await confirmBundledOrcadStartupQualified()

      // Same size and mtime, different bytes.
      const changed = join(slot.slotDir, slot.artifacts.at(-1)!)
      const before = await stat(changed)
      await writeFile(changed, (await readFile(changed, 'utf8')).replace(/\n$/, ' '))
      await utimes(changed, before.atime, before.mtime)
      await expect(preflightBundledOrcadStartup()).rejects.toThrow(/invalid readiness identity/)
      expect(fullReadsSinceLast(count)).toBe(1)
    }
  )
})
