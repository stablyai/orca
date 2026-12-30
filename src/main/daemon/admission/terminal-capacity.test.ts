import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { SpawnRequestFacts } from '../../../shared/terminal/pty/admission/spawn-admission-contract'
import { HostTerminalLedger } from './host-terminal-ledger'
import { TerminalSpawnGate } from './terminal-spawn-gate'

it('reconciles live and reserved slots with the cap across terminal services', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'terminal-capacity-'))
  const gate = (pid: number): TerminalSpawnGate =>
    new TerminalSpawnGate({
      log: () => {},
      now: () => 1_000,
      hostTerminals: new HostTerminalLedger({
        dir: join(directory, 'terminals'),
        maxTerminals: 5,
        pid,
        now: () => 1_000,
        isProcessAlive: () => true,
        log: () => {}
      })
    })
  const current = gate(101)
  const other = gate(102)
  const request: SpawnRequestFacts = {
    clientId: 'cli',
    declaredIntent: null,
    hasAgentSessionClaim: false,
    hasHistorySeed: false,
    deadlineAt: 10_000
  }
  try {
    const otherLive = await other.admit(request)
    otherLive.commit('older-service-session', true)
    const otherStarting = await other.admit(request)
    const first = await current.admit(request)
    first.commit('first', true)
    const second = await current.admit(request)
    second.commit('second', true)
    const starting = await current.admit(request)

    expect(current.readHostTerminalOccupancy()).toEqual({
      terminalsInUse: 5,
      currentServiceLive: 2,
      currentServiceReserved: 1,
      otherServicesInUse: 2
    })
    expect(() => current.admit(request)).toThrow('5 of 5 terminals in use')

    starting.commit('third', true)
    otherStarting.abandon()
    expect(current.readHostTerminalOccupancy()).toEqual({
      terminalsInUse: 4,
      currentServiceLive: 3,
      currentServiceReserved: 0,
      otherServicesInUse: 1
    })

    other.onSessionExit('older-service-session')
    current.onSessionExit('first')
    expect(current.readHostTerminalOccupancy()).toEqual({
      terminalsInUse: 2,
      currentServiceLive: 2,
      currentServiceReserved: 0,
      otherServicesInUse: 0
    })
  } finally {
    current.stopHostTerminals()
    other.stopHostTerminals()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('reports unavailable shared occupancy without changing fail-open admission and recovers after repair', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'terminal-capacity-read-'))
  const ledgerDir = join(directory, 'terminals')
  let now = 1_000
  const ledger = new HostTerminalLedger({
    dir: ledgerDir,
    maxTerminals: 5,
    pid: 101,
    now: () => now,
    isProcessAlive: () => true,
    log: () => {}
  })
  const gate = new TerminalSpawnGate({ log: () => {}, now: () => now, hostTerminals: ledger })
  const request: SpawnRequestFacts = {
    clientId: 'cli',
    declaredIntent: null,
    hasAgentSessionClaim: false,
    hasHistorySeed: false,
    deadlineAt: 10_000
  }
  const otherPath = join(ledgerDir, '102.json')
  const other = { schemaVersion: 1, pid: 102, updatedAt: 1_000, terminals: 2 }
  const expectUnavailable = (): void => {
    expect(gate.readHostTerminalOccupancy()).toEqual({
      terminalsInUse: null,
      currentServiceLive: 1,
      currentServiceReserved: 1,
      otherServicesInUse: null
    })
    expect(ledger.readOthers().terminals).toBe(0)
  }
  try {
    const live = await gate.admit(request)
    live.commit('current', true)
    const starting = await gate.admit(request)
    writeFileSync(otherPath, JSON.stringify(other))
    expect(gate.readHostTerminalOccupancy().terminalsInUse).toBe(4)

    for (const invalid of ['{', JSON.stringify({ ...other, pid: 103 })]) {
      writeFileSync(otherPath, invalid)
      expectUnavailable()
    }
    rmSync(otherPath)
    mkdirSync(otherPath)
    expectUnavailable()
    rmSync(otherPath, { recursive: true })
    writeFileSync(otherPath, JSON.stringify(other))

    renameSync(ledgerDir, join(directory, 'saved'))
    writeFileSync(ledgerDir, 'not a directory')
    expectUnavailable()
    const admitted = await gate.admit(request)
    admitted.abandon()
    rmSync(ledgerDir)
    renameSync(join(directory, 'saved'), ledgerDir)
    now += 60_000
    expect(gate.readHostTerminalOccupancy()).toEqual({
      terminalsInUse: 4,
      currentServiceLive: 1,
      currentServiceReserved: 1,
      otherServicesInUse: 2
    })
    starting.abandon()
  } finally {
    gate.stopHostTerminals()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('recovers directory setup on the regular refresh even when its published share is idle', () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000)
  const directory = mkdtempSync(join(tmpdir(), 'terminal-capacity-setup-'))
  const ledgerDir = join(directory, 'terminals')
  const ledger = new HostTerminalLedger({
    dir: ledgerDir,
    maxTerminals: 5,
    pid: 101,
    isProcessAlive: () => true,
    log: () => {}
  })
  try {
    writeFileSync(ledgerDir, 'temporarily not a directory')
    ledger.start()
    ledger.publish({
      terminals: 0,
      automaticInFlight: 0,
      automaticLive: 0,
      automaticAdmits: []
    })
    expect(ledger.readOthersForStatus()).toBeNull()

    rmSync(ledgerDir)
    mkdirSync(ledgerDir, { mode: 0o700 })
    writeFileSync(
      join(ledgerDir, '102.json'),
      JSON.stringify({ schemaVersion: 1, pid: 102, updatedAt: 1_000, terminals: 2 })
    )
    vi.advanceTimersByTime(60_000)

    expect(ledger.readOthersForStatus()?.terminals).toBe(2)
    expect(JSON.parse(readFileSync(join(ledgerDir, '101.json'), 'utf8'))).toEqual({
      schemaVersion: 1,
      pid: 101,
      updatedAt: 61_000,
      terminals: 0,
      automaticInFlight: 0,
      automaticLive: 0,
      automaticAdmits: []
    })
  } finally {
    ledger.close()
    vi.useRealTimers()
    rmSync(directory, { recursive: true, force: true })
  }
})
