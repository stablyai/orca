import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync } from 'node:fs'
import { chmod, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { OrcadCandidateProcess } from '../../../../main/managed-server/activation/orcad-foreground-candidate-process'
import {
  captureOrcadActivationSnapshot,
  createOrcadActivationTransaction,
  readOrcadActivationRecordStrict,
  readOrcadCandidateProcess,
  recoverInterruptedOrcadActivation,
  withActivatedVersion,
  withOrcadActivationCandidateProcess,
  withOrcadActivationCandidateReady,
  withOrcadActivationIncumbentStopped,
  withOrcadActivationLock,
  withOrcadActivationSnapshot,
  writeOrcadActivationRecord,
  writeOrcadActivationTransaction
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import { acquireProfileStateRuntimeAdmission } from '../../../../main/persistence/profile-state/access/profile-state-access'
import { writeOrcadUpdateFailureNotice } from './serve-orcad-pending-intent'
import {
  reserveSupervisedProfileState,
  supervisedOrcadRecoveryOptions,
  supervisedOrcadSlotOptions
} from './serve-orcad-recovery-options'
import { selectSupervisedOrcadBoot } from './serve-orcad-slot-selection'
import {
  ACTIVE,
  alive,
  CANDIDATE,
  children,
  createCandidateProfile,
  HOST,
  PROFILE_MEMBER,
  recordingTransport,
  STRANDED_SERVER,
  type CandidateProfile
} from './testing/supervised-orcad-profile-fixture'

/** What the next server reads, once, as it starts. */
async function failureNotice(profile: CandidateProfile): Promise<unknown> {
  return existsSync(profile.paths.notice)
    ? JSON.parse(await readFile(profile.paths.notice, 'utf8'))
    : null
}

/** The request a server leaves when it accepts an update. */
function acceptUpdate(profile: CandidateProfile, incumbentPid: number): Promise<void> {
  return writeFile(
    profile.paths.intent,
    JSON.stringify({
      schemaVersion: 1,
      candidateVersion: CANDIDATE,
      candidateAppVersion: '1.4.301',
      buildHash: 'feedfacefeedface',
      fromVersion: '1.4.300',
      requestedAt: '2026-12-01T00:00:00.000Z',
      incumbentPid
    })
  )
}

async function exitedPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  await once(child, 'exit')
  return child.pid!
}

/** The durable state a supervisor killed mid-cutover leaves behind, with a server still holding the profile. */
async function strandCutover(
  profile: CandidateProfile,
  options: {
    /** `journal-only`: the commit was journaled but the record was never written. */
    committed?: boolean | 'journal-only'
    identity?: (real: OrcadCandidateProcess) => OrcadCandidateProcess
    /** Written once the snapshot exists, as a starting server writes its own state. */
    changesState?: boolean
  }
) {
  const stranded = spawn(process.execPath, ['-e', STRANDED_SERVER, profile.paths.lock], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  })
  children.push(stranded)
  await once(stranded, 'message')
  const slotOpts = supervisedOrcadSlotOptions({ ...profile, host: HOST })
  const real = (await readOrcadCandidateProcess(stranded.pid!))!
  await writeFile(
    profile.paths.lock,
    JSON.stringify({
      ...real,
      identity: 'tester',
      version: CANDIDATE,
      acquiredAt: '2026-12-01T00:00:00.000Z',
      nonce: 'candidate-lock'
    })
  )
  await withOrcadActivationLock(
    slotOpts,
    async (lock) => {
      const recordBefore = await readOrcadActivationRecordStrict(slotOpts)
      const now = new Date('2026-12-01T00:00:00.000Z')
      let transaction = withOrcadActivationIncumbentStopped(
        createOrcadActivationTransaction({
          transactionId: '0b6f1c57-51b3-4b7e-8f0e-3f1c2d9a7e55',
          candidateVersion: CANDIDATE,
          appVersion: '1.4.301',
          recordBefore,
          snapshotDirName: 'before-candidate',
          now
        }),
        now
      )
      const captured = await captureOrcadActivationSnapshot(slotOpts, transaction, recordBefore)
      expect(captured.state).toBe('captured')
      transaction = withOrcadActivationCandidateProcess(
        withOrcadActivationSnapshot(transaction, 'captured', now),
        options.identity?.(real) ?? real,
        now
      )
      if (options.committed && captured.state === 'captured') {
        const after = withActivatedVersion(
          recordBefore,
          CANDIDATE,
          captured.snapshot,
          now,
          '1.4.301'
        )
        transaction = withOrcadActivationCandidateReady(transaction, after, now)
        if (options.committed === true) {
          await writeOrcadActivationRecord(slotOpts, after)
        }
      }
      await writeOrcadActivationTransaction(slotOpts, transaction)
      if (options.changesState) {
        await writeFile(join(profile.userDataPath, PROFILE_MEMBER), '{"state":"candidate"}\n')
      }
      lock.retain()
    },
    () => {
      throw new Error('fence unexpectedly held')
    }
  )
  profile.commands.length = 0
  return stranded
}

describe.skipIf(process.platform === 'win32')(
  'recovery after the supervisor is lost mid-cutover',
  () => {
    it('stops the journaled candidate and returns the profile to the incumbent', async () => {
      const profile = await createCandidateProfile()
      const before = await profile.record()
      const stranded = await strandCutover(profile, { changesState: true })
      expect(await profile.select()).toMatchObject({ kind: 'active', slot: { version: ACTIVE } })
      expect(await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')).toContain(
        'before-update'
      )
      expect(alive(stranded.pid!)).toBe(false)
      expect(existsSync(profile.paths.fence)).toBe(false)
      expect(await profile.record()).toEqual(before)
    })

    it('keeps what a later server wrote: once anything else has owned the profile, changed state is never replaced', async () => {
      // The later owner either stopped cleanly (no lock left) or was itself killed (its own lock left).
      for (const left of [null, { pid: 2 ** 22 + 7, startedAtMs: 1 }] as const) {
        const profile = await createCandidateProfile()
        const stranded = await strandCutover(profile, { changesState: true })
        const exited = new Promise((resolve) => stranded.once('exit', resolve))
        stranded.kill('SIGTERM')
        await exited
        await rm(profile.paths.lock)
        await writeFile(join(profile.userDataPath, PROFILE_MEMBER), '{"state":"later-owner"}\n')
        if (left) {
          await writeFile(
            profile.paths.lock,
            JSON.stringify({
              ...left,
              identity: 'tester',
              version: ACTIVE,
              acquiredAt: '2026-12-01T00:00:01.000Z',
              nonce: 'later-owner-lock'
            })
          )
        }
        expect(await profile.select()).toMatchObject({ kind: 'blocked', retry: false })
        expect(await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')).toContain(
          'later-owner'
        )
        expect(existsSync(profile.paths.journal)).toBe(true)
      }
    })

    it('never signals a process that only reuses the journaled pid, and keeps the fence, committed or not', async () => {
      for (const committed of [false, true, 'journal-only'] as const) {
        const profile = await createCandidateProfile()
        const before = await profile.record()
        const stranded = await strandCutover(profile, {
          committed,
          identity: (real) => ({
            pid: real.pid,
            startedAtMs: 1,
            linuxStartTicks: '1',
            bootId: 'another-boot'
          })
        })
        expect(await profile.select()).toMatchObject({ kind: 'blocked', retry: false })
        expect(alive(stranded.pid!)).toBe(true)
        expect(existsSync(profile.paths.journal)).toBe(true)
        // The record moves only with the commit that was already durable.
        expect(await profile.record()).toEqual(
          committed === true ? expect.objectContaining({ active: CANDIDATE }) : before
        )
      }
    })

    it('starts a committed slot after an unproven stop only when nothing owns the profile', async () => {
      const recover = (profile: CandidateProfile) =>
        recoverInterruptedOrcadActivation({
          ...supervisedOrcadRecoveryOptions({ ...profile, host: HOST }),
          stopForegroundCandidate: async () => 'still-running'
        })
      const owned = await createCandidateProfile()
      const owner = await strandCutover(owned, { committed: true })
      expect(await recover(owned)).toMatchObject({ outcome: 'refused', verdict: 'unverifiable' })
      expect(existsSync(owned.paths.journal)).toBe(true)
      expect(alive(owner.pid!)).toBe(true)

      const free = await createCandidateProfile()
      const gone = await strandCutover(free, { committed: true })
      const exited = new Promise((resolve) => gone.once('exit', resolve))
      gone.kill('SIGTERM')
      await exited
      expect(await recover(free)).toMatchObject({ outcome: 'recovered', resolution: 'committed' })
      expect(existsSync(free.paths.fence)).toBe(false)
    })

    it('finishes a restore that an earlier recovery left half done', async () => {
      const profile = await createCandidateProfile()
      const stranded = await strandCutover(profile, { changesState: true })
      const exited = new Promise((resolve) => stranded.once('exit', resolve))
      stranded.kill('SIGTERM')
      await exited
      // As if the supervisor died after the live member was moved aside and before the snapshot's copy landed.
      await rm(join(profile.userDataPath, PROFILE_MEMBER))
      expect(await profile.select()).toMatchObject({ kind: 'active', slot: { version: ACTIVE } })
      expect(await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')).toContain(
        'before-update'
      )
      expect(existsSync(profile.paths.fence)).toBe(false)
    })

    it('recovers an interrupted cutover from a newer manual base tarball even when the superseded slot is gone', async () => {
      const profile = await createCandidateProfile()
      await writeFile(
        join(profile.appRoot, 'VERSION'),
        'orca 1.4.305\norcad 0.1.0+111111111111\nnode 22.14.0\ntarget linux-x64-glibc\n'
      )
      const stranded = await strandCutover(profile, { changesState: true })
      const exited = new Promise((resolve) => stranded.once('exit', resolve))
      stranded.kill('SIGTERM')
      await exited
      await rm(profile.activeDir, { recursive: true, force: true })

      const logs: string[] = []
      expect(
        await selectSupervisedOrcadBoot({
          appRoot: profile.appRoot,
          userDataPath: profile.userDataPath,
          conn: profile.conn,
          host: HOST,
          log: (line) => logs.push(line)
        })
      ).toEqual({ kind: 'base', reason: 'newer-base' })
      expect(logs).toContainEqual(
        expect.stringContaining('restored-incumbent, active base tarball')
      )
      expect(await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')).toContain(
        'before-update'
      )
      expect(existsSync(profile.paths.fence)).toBe(false)
      expect(existsSync(profile.paths.journal)).toBe(false)
    })

    // Root ignores directory permissions, which is how this test makes the release fail.
    it.skipIf(process.getuid?.() === 0)(
      'keeps a profile reservation it cannot remove, without throwing, and removes it at the next release',
      async () => {
        const profile = await createCandidateProfile()
        const admitted = (): boolean => {
          try {
            acquireProfileStateRuntimeAdmission(profile.userDataPath).release()
            return true
          } catch {
            return false
          }
        }
        const reservation = reserveSupervisedProfileState(profile.userDataPath)
        const owners = join(
          await realpath(profile.userDataPath),
          '.profile-state-access',
          'maintenance'
        )
        await chmod(owners, 0o500)
        try {
          expect(reservation.release()).toBe(false)
          expect(admitted()).toBe(false)
        } finally {
          await chmod(owners, 0o700)
        }
        expect(reservation.release()).toBe(true)
        expect(admitted()).toBe(true)
      }
    )

    it.skipIf(process.getuid?.() === 0)(
      'does not report a restore as done while its own reservation still keeps every server out',
      async () => {
        const profile = await createCandidateProfile()
        const stranded = await strandCutover(profile, { changesState: true })
        const exited = new Promise((resolve) => stranded.once('exit', resolve))
        stranded.kill('SIGTERM')
        await exited
        const owners = join(
          await realpath(profile.userDataPath),
          '.profile-state-access',
          'maintenance'
        )
        // The reservation exists only during the restore; from then on it cannot be removed.
        let locked = false
        const conn = recordingTransport([], undefined, (command) => {
          if (!locked && command.includes('state.tar') && existsSync(owners)) {
            locked = true
            chmodSync(owners, 0o500)
          }
          return undefined
        })
        const recover = (): Promise<string> =>
          recoverInterruptedOrcadActivation(
            supervisedOrcadRecoveryOptions({ ...profile, conn, host: HOST })
          ).then(
            (result) => result.outcome,
            () => 'threw'
          )
        try {
          expect(await recover()).not.toBe('recovered')
          expect(locked).toBe(true)
          expect(existsSync(profile.paths.journal)).toBe(true)
          expect(existsSync(profile.paths.fence)).toBe(true)
        } finally {
          await chmod(owners, 0o700)
        }
        expect(await recover()).toBe('recovered')
        expect(existsSync(profile.paths.fence)).toBe(false)
        expect(await readFile(join(profile.userDataPath, PROFILE_MEMBER), 'utf8')).toContain(
          'before-update'
        )
        acquireProfileStateRuntimeAdmission(profile.userDataPath).release()
      }
    )

    it('tells the next server that an update cut off after it was accepted failed, whichever step was reached', async () => {
      // Real pids: one that is gone, as after a kill, and one still running whose supervisor may yet act.
      const gone = await exitedPid()
      const failed = { failurePhase: 'install', targetVersion: '1.4.301' }

      const beforeCutover = await createCandidateProfile()
      await acceptUpdate(beforeCutover, gone)
      expect(await beforeCutover.select()).toMatchObject({ slot: { version: ACTIVE } })
      expect(await failureNotice(beforeCutover)).toMatchObject(failed)
      expect(existsSync(beforeCutover.paths.intent)).toBe(false)

      const duringCutover = await createCandidateProfile()
      await strandCutover(duringCutover, { changesState: true })
      expect(await duringCutover.select()).toMatchObject({ slot: { version: ACTIVE } })
      expect(await failureNotice(duringCutover)).toMatchObject(failed)

      const committed = await createCandidateProfile()
      await strandCutover(committed, { committed: 'journal-only' })
      expect(await committed.select()).toMatchObject({ slot: { version: CANDIDATE } })
      expect(await failureNotice(committed)).toBeNull()

      const stillServing = await createCandidateProfile()
      await acceptUpdate(stillServing, process.pid)
      await stillServing.select()
      expect(await failureNotice(stillServing)).toBeNull()
      expect(existsSync(stillServing.paths.intent)).toBe(true)
    })

    it('keeps the exact reason a failed cutover already left, and reports nothing once a manual install reached that version', async () => {
      const explained = await createCandidateProfile()
      await strandCutover(explained, { changesState: true })
      await acceptUpdate(explained, await exitedPid())
      await writeOrcadUpdateFailureNotice(explained.userDataPath, '1.4.301', 'the disk was full')
      const lines: string[] = []
      await explained.select(explained.conn, (line) => lines.push(line))
      expect(lines.join()).not.toContain('Could not record')
      expect(await failureNotice(explained)).toMatchObject({ message: 'the disk was full' })
      expect(existsSync(explained.paths.intent)).toBe(false)

      for (const left of ['cutover', 'request', 'notice'] as const) {
        const installedByHand = await createCandidateProfile()
        await writeFile(
          join(installedByHand.appRoot, 'VERSION'),
          'orca 1.4.301\norcad 0.1.0+111111111111\nnode 22.14.0\ntarget linux-x64-glibc\n'
        )
        if (left === 'cutover') {
          await strandCutover(installedByHand, { changesState: true })
        }
        await (left === 'notice'
          ? writeOrcadUpdateFailureNotice(installedByHand.userDataPath, '1.4.301', 'it failed')
          : acceptUpdate(installedByHand, await exitedPid()))
        expect(await installedByHand.select()).toMatchObject({ kind: 'base', reason: 'newer-base' })
        expect(await failureNotice(installedByHand)).toBeNull()
        expect(existsSync(installedByHand.paths.intent)).toBe(false)
      }
    })

    it('still starts the previous server when the failure cannot be written down', async () => {
      const profile = await createCandidateProfile()
      await strandCutover(profile, { changesState: true })
      await mkdir(profile.paths.notice)
      const lines: string[] = []
      expect(await profile.select(profile.conn, (line) => lines.push(line))).toMatchObject({
        slot: { version: ACTIVE }
      })
      expect(lines.join()).toContain('Could not record that a server update failed')
    })

    it('stops a committed candidate that never heard its commit, then boots the committed slot', async () => {
      const profile = await createCandidateProfile()
      const stranded = await strandCutover(profile, { committed: true })
      expect(await profile.select()).toMatchObject({ kind: 'active', slot: { version: CANDIDATE } })
      expect(alive(stranded.pid!)).toBe(false)
      expect(existsSync(profile.paths.fence)).toBe(false)
      expect(await profile.record()).toMatchObject({ active: CANDIDATE, previous: ACTIVE })
    })
  }
)
