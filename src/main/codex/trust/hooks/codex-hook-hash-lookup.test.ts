import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  _internals,
  lookupCodexHookAnswer,
  readFreshCodexHookAnswerAsync,
  readKnownCodexHookAnswer,
  readKnownCodexHookAnswerAsync,
  resolveCodexHookAnswer,
  resolveCodexHookAnswerForLaunch,
  startCodexHookHashLookup
} from './codex-hook-hash-lookup'
import { getCodexHookTrustMemoPath, memoizeCodexHookAnswerAsync } from './codex-hook-trust-memo'
import { fingerprintCodexSync } from './codex-hook-trust-derivation'
import { buildCodexHookCommand } from '../../hooks/definitions/codex-hook-command-form'
import { getManagedScriptPath } from '../../hooks/definitions/codex-hook-definition'

const memoRead = vi.hoisted(
  (): {
    hold: { path: string; pause: () => Promise<void> } | undefined
    holdWrite: { prefix: string; pause: () => Promise<void> } | undefined
    holdStat: { path: string; skip: number; pause: () => Promise<void> } | undefined
    holdAfterStat: { path: string; pause: () => Promise<void> } | undefined
  } => ({ hold: undefined, holdWrite: undefined, holdStat: undefined, holdAfterStat: undefined })
)

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof fs>()
  return {
    ...original,
    readFile: async (...args: Parameters<typeof original.readFile>) => {
      const contents = await original.readFile(...args)
      const hold = memoRead.hold
      if (hold && hold.path === args[0]) {
        memoRead.hold = undefined
        await hold.pause()
      }
      return contents
    },
    stat: async (...args: Parameters<typeof original.stat>) => {
      const holdStat = memoRead.holdStat
      if (holdStat && holdStat.path === args[0]) {
        if (holdStat.skip > 0) {
          holdStat.skip -= 1
        } else {
          memoRead.holdStat = undefined
          await holdStat.pause()
        }
      }
      const info = await original.stat(...args)
      const holdAfterStat = memoRead.holdAfterStat
      if (holdAfterStat && holdAfterStat.path === args[0]) {
        memoRead.holdAfterStat = undefined
        await holdAfterStat.pause()
      }
      return info
    },
    writeFile: async (...args: Parameters<typeof original.writeFile>) => {
      const holdWrite = memoRead.holdWrite
      if (holdWrite && typeof args[0] === 'string' && args[0].startsWith(holdWrite.prefix)) {
        memoRead.holdWrite = undefined
        await holdWrite.pause()
      }
      return original.writeFile(...args)
    }
  }
})

const { mkdtemp, mkdir, readFile, rm, writeFile } = fs
const hashes = { session_start: 'fixture-session-start' }
const windows = process.platform === 'win32'
const noMaintenance = new Promise<void>(() => {})
let root: string
let command: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-hook-lookup-'))
  const home = join(root, 'home')
  const codexHome = join(root, 'codex-home')
  await Promise.all([mkdir(home), mkdir(codexHome)])
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('CODEX_HOME', codexHome)
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  vi.stubEnv('TMPDIR', root)
  vi.stubEnv('TEMP', root)
  vi.stubEnv('TMP', root)
  vi.stubEnv('PATH', [root, process.env.PATH].join(delimiter))
  command = buildCodexHookCommand(getManagedScriptPath())
})

afterEach(async () => {
  _internals.resetForTesting()
  memoRead.hold = undefined
  memoRead.holdWrite = undefined
  memoRead.holdStat = undefined
  memoRead.holdAfterStat = undefined
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

async function writeProbe(name: string, codexVersion: string): Promise<string> {
  const path = join(root, windows ? `${name}.cmd` : name)
  await writeFile(
    path,
    windows ? `@echo ${codexVersion}\r\n` : `#!/bin/sh\nprintf '%s\\n' '${codexVersion}'\n`,
    { mode: 0o700 }
  )
  return path
}

it('yields during offline lookup and still returns the persisted answer for zero-wait launch', async () => {
  const codexVersion = 'codex-cli offline-fixture'
  const binary = await writeProbe('codex', codexVersion)
  const answer = { kind: 'hashes', codexVersion, hashes } as const
  await memoizeCodexHookAnswerAsync(binary, fingerprintCodexSync(binary)!, command, answer)

  let completed = false
  const lookup = lookupCodexHookAnswer(binary, command)
  void lookup.then(() => {
    completed = true
  })
  await Promise.resolve()
  expect(completed).toBe(false)
  expect(await resolveCodexHookAnswerForLaunch(0)).toEqual(answer)
  expect(await lookup).toEqual(answer)
  expect(await readKnownCodexHookAnswerAsync(binary)).toEqual(answer)
})

it('keeps both concurrent version answers and preserves zero-wait launch before and after PATH hydration', async () => {
  const first = await writeProbe('codex', 'codex-cli first-fixture')
  const second = await writeProbe('other-codex', 'codex-cli second-fixture')
  const hydrated = Promise.withResolvers<void>()
  startCodexHookHashLookup(hydrated.promise, noMaintenance)
  const firstResult = resolveCodexHookAnswer()
  const secondResult = resolveCodexHookAnswer(second)
  try {
    expect(await resolveCodexHookAnswerForLaunch(0)).toBeNull()
    await writeFile(
      getCodexHookTrustMemoPath(),
      JSON.stringify({
        versions: {
          'codex-cli first-fixture': { command, hashes },
          'codex-cli second-fixture': { command, hashes }
        }
      })
    )
  } finally {
    hydrated.resolve()
    await Promise.allSettled([firstResult, secondResult])
  }
  expect(await firstResult).toEqual({
    kind: 'hashes',
    codexVersion: 'codex-cli first-fixture',
    hashes
  })
  expect(await secondResult).toEqual({
    kind: 'hashes',
    codexVersion: 'codex-cli second-fixture',
    hashes
  })
  const memo = JSON.parse(await readFile(getCodexHookTrustMemoPath(), 'utf8'))
  expect(Object.values(memo.binaries)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ codexVersion: 'codex-cli first-fixture' }),
      expect.objectContaining({ codexVersion: 'codex-cli second-fixture' })
    ])
  )
  expect(await resolveCodexHookAnswerForLaunch(0)).toEqual(await firstResult)
  expect(await readKnownCodexHookAnswerAsync(first)).toEqual(await firstResult)
})

it('uses a newly completed refusal over an older memo snapshot', async () => {
  const previousVersion = 'codex-cli previous-fixture'
  const codexVersion = 'codex-cli updated-fixture'
  const shim = await writeProbe('codex', codexVersion)
  const other = await writeProbe('other-codex', codexVersion)
  const refusal = { kind: 'refused', codexVersion, failure: 'fixture refusal' } as const
  await memoizeCodexHookAnswerAsync(shim, fingerprintCodexSync(shim)!, command, {
    kind: 'hashes',
    codexVersion: previousVersion,
    hashes
  })
  await memoizeCodexHookAnswerAsync(other, fingerprintCodexSync(other)!, command, refusal)
  startCodexHookHashLookup(Promise.resolve(), noMaintenance)

  const captured = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  memoRead.hold = {
    path: getCodexHookTrustMemoPath(),
    pause: () => {
      captured.resolve()
      return resume.promise
    }
  }
  const lookup = readKnownCodexHookAnswerAsync(shim)
  try {
    await captured.promise
    expect(await resolveCodexHookAnswer(shim)).toEqual(refusal)
  } finally {
    resume.resolve()
    await lookup.catch(() => undefined)
  }
  expect(await lookup).toEqual(refusal)
})

it('returns a newly remembered refusal immediately while its async memo write is in flight', async () => {
  const previousVersion = 'codex-cli previous-fixture'
  const codexVersion = 'codex-cli refused-in-flight'
  const shim = await writeProbe('codex', codexVersion)
  const other = await writeProbe('other-codex', codexVersion)
  const refusal = { kind: 'refused', codexVersion, failure: 'in-flight refusal' } as const
  await memoizeCodexHookAnswerAsync(shim, fingerprintCodexSync(shim)!, command, {
    kind: 'hashes',
    codexVersion: previousVersion,
    hashes
  })
  await memoizeCodexHookAnswerAsync(other, fingerprintCodexSync(other)!, command, refusal)
  startCodexHookHashLookup(Promise.resolve(), noMaintenance)

  const writePaused = Promise.withResolvers<void>()
  const allowWrite = Promise.withResolvers<void>()
  memoRead.holdWrite = {
    prefix: `${getCodexHookTrustMemoPath()}.`,
    pause: () => {
      writePaused.resolve()
      return allowWrite.promise
    }
  }

  const derivation = resolveCodexHookAnswer(shim)
  try {
    await writePaused.promise
    // Both sync and async readers must observe the remembered refusal rather than stale disk hashes.
    expect(readKnownCodexHookAnswer(shim)).toEqual(refusal)
    expect(await readKnownCodexHookAnswerAsync(shim)).toEqual(refusal)
  } finally {
    allowWrite.resolve()
    await derivation.catch(() => undefined)
  }
  expect(await derivation).toEqual(refusal)
})

it('delivers a remembered refusal to launch callers without waiting for slow memo persistence', async () => {
  const codexVersion = 'codex-cli launch-refused-in-flight'
  await writeProbe('codex', codexVersion)
  const other = await writeProbe('other-codex', codexVersion)
  const refusal = { kind: 'refused', codexVersion, failure: 'launch refusal' } as const
  await memoizeCodexHookAnswerAsync(other, fingerprintCodexSync(other)!, command, refusal)
  startCodexHookHashLookup(Promise.resolve(), noMaintenance)

  const writePaused = Promise.withResolvers<void>()
  const allowWrite = Promise.withResolvers<void>()
  memoRead.holdWrite = {
    prefix: `${getCodexHookTrustMemoPath()}.`,
    pause: () => {
      writePaused.resolve()
      return allowWrite.promise
    }
  }

  try {
    // Launch lookup must settle with the refusal while advisory memo persistence is still blocked.
    const launchAnswer = resolveCodexHookAnswerForLaunch(1_500)
    await writePaused.promise
    expect(await launchAnswer).toEqual(refusal)
  } finally {
    allowWrite.resolve()
    await _internals.drainDerivationsForTesting()
  }
})

it('supersedes stale memo hashes when a binary is replaced and refused during async memo read', async () => {
  const versionA = 'codex-cli swap-before'
  const versionB = 'codex-cli swap-after-refused'
  const codexBin = await writeProbe('codex', versionA)
  const otherB = await writeProbe('other-b', versionB)
  const refusalB = { kind: 'refused', codexVersion: versionB, failure: 'b refused' } as const
  await memoizeCodexHookAnswerAsync(codexBin, fingerprintCodexSync(codexBin)!, command, {
    kind: 'hashes',
    codexVersion: versionA,
    hashes
  })
  await memoizeCodexHookAnswerAsync(otherB, fingerprintCodexSync(otherB)!, command, refusalB)
  startCodexHookHashLookup(Promise.resolve(), noMaintenance)

  const readPaused = Promise.withResolvers<void>()
  const allowRead = Promise.withResolvers<void>()
  memoRead.hold = {
    path: getCodexHookTrustMemoPath(),
    pause: () => {
      readPaused.resolve()
      return allowRead.promise
    }
  }

  const pending = readKnownCodexHookAnswerAsync(codexBin)
  try {
    await readPaused.promise
    // Replace codexBin on disk with versionB (different content/size) and remember its refusal.
    await writeFile(
      codexBin,
      windows
        ? `@echo ${versionB}\r\n@rem swapped binary payload\r\n`
        : `#!/bin/sh\n# swapped binary payload\nprintf '%s\\n' '${versionB}'\n`,
      { mode: 0o700 }
    )
    expect(await resolveCodexHookAnswer(codexBin)).toEqual(refusalB)
  } finally {
    allowRead.resolve()
    await pending.catch(() => undefined)
  }
  expect(await pending).toEqual(refusalB)
})

it('returns the new binary memo answer rather than a stale remembered answer after an on-disk replacement', async () => {
  const versionA = 'codex-cli pre-upgrade-a'
  const versionB = 'codex-cli post-upgrade-b'
  const codexBin = await writeProbe('codex', versionA)
  const otherA = await writeProbe('other-a', versionA)
  const answerA = { kind: 'hashes', codexVersion: versionA, hashes } as const
  const refusalB = { kind: 'refused', codexVersion: versionB, failure: 'b refused' } as const
  await memoizeCodexHookAnswerAsync(otherA, fingerprintCodexSync(otherA)!, command, answerA)
  startCodexHookHashLookup(Promise.resolve(), noMaintenance)

  // Remember answerA in memory for codexBin.
  expect(await resolveCodexHookAnswer(codexBin)).toEqual(answerA)

  // Replace codexBin on disk with versionB and seed the memo for the new fingerprint.
  await writeFile(
    codexBin,
    windows
      ? `@echo ${versionB}\r\n@rem upgraded binary payload\r\n`
      : `#!/bin/sh\n# upgraded binary payload\nprintf '%s\\n' '${versionB}'\n`,
    { mode: 0o700 }
  )
  await memoizeCodexHookAnswerAsync(codexBin, fingerprintCodexSync(codexBin)!, command, refusalB)

  // Reading known answer must observe versionB's memoized refusal, never stale remembered answerA.
  expect(await readKnownCodexHookAnswerAsync(codexBin)).toEqual(refusalB)
})

it('prefers a refusal remembered during post-memo re-fingerprinting over stale memo hashes', async () => {
  const oldVersion = 'codex-cli shim-old-version'
  const upgradedVersion = 'codex-cli shim-upgraded-refused'
  const shim = await writeProbe('codex', upgradedVersion)
  const other = await writeProbe('other-upgraded', upgradedVersion)
  const refusal = {
    kind: 'refused',
    codexVersion: upgradedVersion,
    failure: 'upgraded shim refused'
  } as const
  await memoizeCodexHookAnswerAsync(shim, fingerprintCodexSync(shim)!, command, {
    kind: 'hashes',
    codexVersion: oldVersion,
    hashes
  })
  await memoizeCodexHookAnswerAsync(other, fingerprintCodexSync(other)!, command, refusal)
  startCodexHookHashLookup(Promise.resolve(), noMaintenance)

  const realShim = await fs.realpath(shim)
  const statPaused = Promise.withResolvers<void>()
  const allowStat = Promise.withResolvers<void>()
  memoRead.holdStat = {
    path: realShim,
    skip: 1,
    pause: () => {
      statPaused.resolve()
      return allowStat.promise
    }
  }

  const writePaused = Promise.withResolvers<void>()
  const allowWrite = Promise.withResolvers<void>()
  const pending = readKnownCodexHookAnswerAsync(shim)
  let derivation: Promise<unknown> | undefined
  try {
    await statPaused.promise
    memoRead.holdWrite = {
      prefix: `${getCodexHookTrustMemoPath()}.`,
      pause: () => {
        writePaused.resolve()
        return allowWrite.promise
      }
    }
    derivation = resolveCodexHookAnswer(shim)
    await writePaused.promise
    allowStat.resolve()
    expect(await pending).toEqual(refusal)
  } finally {
    allowStat.resolve()
    allowWrite.resolve()
    await pending.catch(() => undefined)
    await derivation?.catch(() => undefined)
    await _internals.drainDerivationsForTesting()
  }
})

it('waits for memo persistence before exposing newly derived hashes to launch callers', async () => {
  const codexVersion = 'codex-cli hashes-persist-first'
  const codexBin = await writeProbe('codex', codexVersion)
  const other = await writeProbe('other-hashes', codexVersion)
  const expected = { kind: 'hashes', codexVersion, hashes } as const
  await memoizeCodexHookAnswerAsync(other, fingerprintCodexSync(other)!, command, expected)
  startCodexHookHashLookup(Promise.resolve(), noMaintenance)

  const writePaused = Promise.withResolvers<void>()
  const allowWrite = Promise.withResolvers<void>()
  memoRead.holdWrite = {
    prefix: `${getCodexHookTrustMemoPath()}.`,
    pause: () => {
      writePaused.resolve()
      return allowWrite.promise
    }
  }

  let launchSettled = false
  const launchAnswer = resolveCodexHookAnswerForLaunch(1_500).then((result) => {
    launchSettled = true
    return result
  })
  try {
    await writePaused.promise
    for (let i = 0; i < 6; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    expect(launchSettled).toBe(false)
    expect(readKnownCodexHookAnswer(codexBin)).not.toEqual(expected)
    allowWrite.resolve()
    expect(await launchAnswer).toEqual(expected)
    const memoRaw = await readFile(getCodexHookTrustMemoPath(), 'utf-8')
    expect(memoRaw).toContain(fingerprintCodexSync(codexBin)!)
  } finally {
    allowWrite.resolve()
    await launchAnswer.catch(() => undefined)
    await _internals.drainDerivationsForTesting()
  }
})

it('does not let an older hash derivation overwrite a newer binary refusal at the same path', async () => {
  const versionA = 'codex-cli stale-derivation-a'
  const versionB = 'codex-cli newer-refused-b'
  const codexBin = await writeProbe('codex', versionA)
  const otherA = await writeProbe('other-a-stale', versionA)
  const otherB = await writeProbe('other-b-newer', versionB)
  const answerA = { kind: 'hashes', codexVersion: versionA, hashes } as const
  const refusalB = { kind: 'refused', codexVersion: versionB, failure: 'b refused' } as const
  await memoizeCodexHookAnswerAsync(otherA, fingerprintCodexSync(otherA)!, command, answerA)
  await memoizeCodexHookAnswerAsync(otherB, fingerprintCodexSync(otherB)!, command, refusalB)
  startCodexHookHashLookup(Promise.resolve(), noMaintenance)

  const writeAPaused = Promise.withResolvers<void>()
  const allowWriteA = Promise.withResolvers<void>()
  memoRead.holdWrite = {
    prefix: `${getCodexHookTrustMemoPath()}.`,
    pause: () => {
      writeAPaused.resolve()
      return allowWriteA.promise
    }
  }

  const realCodexBin = await fs.realpath(codexBin)
  const staleStatPaused = Promise.withResolvers<void>()
  const allowStaleCaller = Promise.withResolvers<void>()
  const derivationA = resolveCodexHookAnswer(codexBin)
  const launchWaiterA = resolveCodexHookAnswer(codexBin, false, false)
  let staleCaller: Promise<unknown> | undefined
  let derivationB: Promise<unknown> | undefined
  let allowWriteB: PromiseWithResolvers<void> | undefined
  try {
    await writeAPaused.promise
    // A second caller captures fingerprint A before the binary swap, then joins runA after B refuses.
    memoRead.holdAfterStat = {
      path: realCodexBin,
      pause: () => {
        staleStatPaused.resolve()
        return allowStaleCaller.promise
      }
    }
    staleCaller = lookupCodexHookAnswer(codexBin, command)
    await staleStatPaused.promise

    // Replace codexBin on disk with versionB while derivationA is paused on memo persistence.
    await writeFile(
      codexBin,
      windows
        ? `@echo ${versionB}\r\n@rem replaced binary b\r\n`
        : `#!/bin/sh\n# replaced binary b\nprintf '%s\\n' '${versionB}'\n`,
      { mode: 0o700 }
    )
    // Derivation B publishes its refusal immediately; its memo write queues behind A.
    derivationB = resolveCodexHookAnswer(codexBin, false, false)
    expect(await derivationB).toEqual(refusalB)

    // Releasing the stale caller joins in-flight runA; it must not re-arm runA's token over B.
    allowStaleCaller.resolve()
    for (let i = 0; i < 6; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }

    // Hold B's queued memo write so disk still lacks B when A finishes.
    const writeBPaused = Promise.withResolvers<void>()
    allowWriteB = Promise.withResolvers<void>()
    const resumeWriteB = allowWriteB
    memoRead.holdWrite = {
      prefix: `${getCodexHookTrustMemoPath()}.`,
      pause: () => {
        writeBPaused.resolve()
        return resumeWriteB.promise
      }
    }
    allowWriteA.resolve()
    // Superseded derivation A and its launch waiter must receive B's refusal, never A's obsolete hashes.
    expect(await derivationA).toEqual(refusalB)
    expect(await launchWaiterA).toEqual(refusalB)
    await writeBPaused.promise

    // A's completion must NOT have overwritten B's remembered refusal in memory.
    expect(readKnownCodexHookAnswer(codexBin)).toEqual(refusalB)
    expect(await readKnownCodexHookAnswerAsync(codexBin)).toEqual(refusalB)
    allowWriteB.resolve()
  } finally {
    allowStaleCaller.resolve()
    allowWriteA.resolve()
    allowWriteB?.resolve()
    await derivationA.catch(() => undefined)
    await launchWaiterA.catch(() => undefined)
    await staleCaller?.catch(() => undefined)
    await derivationB?.catch(() => undefined)
    await _internals.drainDerivationsForTesting()
  }
})

it('returns A hashes after an A -> B (refused) -> A symlink rollback while A is persisting', async () => {
  const versionA = 'codex-cli rollback-working-a'
  const versionB = 'codex-cli rollback-refused-b'
  const targetA = await writeProbe('target-a', versionA)
  const targetB = await writeProbe('target-b', versionB)
  const otherA = await writeProbe('other-rollback-a', versionA)
  const otherB = await writeProbe('other-rollback-b', versionB)
  const linkPath = join(root, windows ? 'codex-rollback.cmd' : 'codex-rollback')
  try {
    await fs.symlink(targetA, linkPath)
  } catch {
    return
  }
  const answerA = { kind: 'hashes', codexVersion: versionA, hashes } as const
  const refusalB = { kind: 'refused', codexVersion: versionB, failure: 'b refused' } as const
  await memoizeCodexHookAnswerAsync(otherA, fingerprintCodexSync(otherA)!, command, answerA)
  await memoizeCodexHookAnswerAsync(otherB, fingerprintCodexSync(otherB)!, command, refusalB)
  startCodexHookHashLookup(Promise.resolve(), noMaintenance)

  const writeAPaused = Promise.withResolvers<void>()
  const allowWriteA = Promise.withResolvers<void>()
  memoRead.holdWrite = {
    prefix: `${getCodexHookTrustMemoPath()}.`,
    pause: () => {
      writeAPaused.resolve()
      return allowWriteA.promise
    }
  }

  const derivationA = resolveCodexHookAnswer(linkPath)
  let rolledBackLaunch: Promise<unknown> | undefined
  try {
    await writeAPaused.promise
    await fs.unlink(linkPath)
    await fs.symlink(targetB, linkPath)
    expect(await resolveCodexHookAnswer(linkPath, false, false)).toEqual(refusalB)

    // Roll the symlink back to working targetA while derivationA is still pending persistence.
    await fs.unlink(linkPath)
    await fs.symlink(targetA, linkPath)
    rolledBackLaunch = resolveCodexHookAnswer(linkPath, false, false)

    allowWriteA.resolve()
    expect(await rolledBackLaunch).toEqual(answerA)
    expect(await derivationA).toEqual(answerA)
  } finally {
    allowWriteA.resolve()
    await derivationA.catch(() => undefined)
    await rolledBackLaunch?.catch(() => undefined)
    await _internals.drainDerivationsForTesting()
  }
})

it('re-fingerprints in readFreshCodexHookAnswerAsync when a symlink switches to a refused binary mid-stat', async () => {
  const versionA = 'codex-cli fresh-stat-a'
  const versionB = 'codex-cli fresh-stat-refused-b'
  const targetA = await writeProbe('fresh-a', versionA)
  const targetB = await writeProbe('fresh-b', versionB)
  const otherB = await writeProbe('other-fresh-b', versionB)
  const linkPath = join(root, windows ? 'codex-fresh.cmd' : 'codex-fresh')
  try {
    await fs.symlink(targetA, linkPath)
  } catch {
    return
  }
  const refusalB = { kind: 'refused', codexVersion: versionB, failure: 'b refused' } as const
  await memoizeCodexHookAnswerAsync(otherB, fingerprintCodexSync(otherB)!, command, refusalB)
  startCodexHookHashLookup(Promise.resolve(), noMaintenance)

  const realTargetA = await fs.realpath(targetA)
  const statPaused = Promise.withResolvers<void>()
  const allowStat = Promise.withResolvers<void>()
  memoRead.holdStat = {
    path: realTargetA,
    skip: 0,
    pause: () => {
      statPaused.resolve()
      return allowStat.promise
    }
  }

  const freshRead = readFreshCodexHookAnswerAsync(linkPath)
  try {
    await statPaused.promise
    await fs.unlink(linkPath)
    await fs.symlink(targetB, linkPath)
    expect(await resolveCodexHookAnswer(linkPath, false, false)).toEqual(refusalB)
    allowStat.resolve()
    expect(await freshRead).toEqual(refusalB)
  } finally {
    allowStat.resolve()
    await freshRead.catch(() => undefined)
    await _internals.drainDerivationsForTesting()
  }
})

it('re-fingerprints in lookupCodexHookAnswer and readKnownCodexHookAnswerAsync when a swap lands mid-stat', async () => {
  const versionA = 'codex-cli initial-stat-a'
  const versionB = 'codex-cli initial-stat-refused-b'
  const targetA = await writeProbe('init-a', versionA)
  const targetB = await writeProbe('init-b', versionB)
  const otherA = await writeProbe('other-init-a', versionA)
  const otherB = await writeProbe('other-init-b', versionB)
  const linkPath = join(root, windows ? 'codex-init.cmd' : 'codex-init')
  try {
    await fs.symlink(targetA, linkPath)
  } catch {
    return
  }
  const answerA = { kind: 'hashes', codexVersion: versionA, hashes } as const
  const refusalB = { kind: 'refused', codexVersion: versionB, failure: 'b refused' } as const
  await memoizeCodexHookAnswerAsync(otherA, fingerprintCodexSync(otherA)!, command, answerA)
  await memoizeCodexHookAnswerAsync(otherB, fingerprintCodexSync(otherB)!, command, refusalB)
  startCodexHookHashLookup(Promise.resolve(), noMaintenance)

  // Warm A's hashes into the in-memory store first.
  expect(await resolveCodexHookAnswer(linkPath)).toEqual(answerA)

  const realTargetA = await fs.realpath(targetA)
  for (const runCheck of [
    () => lookupCodexHookAnswer(linkPath, command),
    () => readKnownCodexHookAnswerAsync(linkPath)
  ]) {
    const statPaused = Promise.withResolvers<void>()
    const allowStat = Promise.withResolvers<void>()
    memoRead.holdStat = {
      path: realTargetA,
      skip: 0,
      pause: () => {
        statPaused.resolve()
        return allowStat.promise
      }
    }
    const pendingRead = runCheck()
    try {
      await statPaused.promise
      await fs.unlink(linkPath)
      await fs.symlink(targetB, linkPath)
      expect(await resolveCodexHookAnswer(linkPath, false, false)).toEqual(refusalB)
      allowStat.resolve()
      expect(await pendingRead).toEqual(refusalB)
    } finally {
      allowStat.resolve()
      await pendingRead.catch(() => undefined)
      await _internals.drainDerivationsForTesting()
    }
    // Reset symlink back to targetA and re-warm A as latest before the second reader check.
    await fs.unlink(linkPath)
    await fs.symlink(targetA, linkPath)
    expect(await resolveCodexHookAnswer(linkPath)).toEqual(answerA)
  }
})
