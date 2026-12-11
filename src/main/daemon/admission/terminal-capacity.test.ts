import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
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
  const ledger = new HostTerminalLedger({
    dir: ledgerDir,
    maxTerminals: 5,
    pid: 101,
    now: () => 1_000,
    isProcessAlive: () => true,
    log: () => {}
  })
  const gate = new TerminalSpawnGate({ log: () => {}, now: () => 1_000, hostTerminals: ledger })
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
