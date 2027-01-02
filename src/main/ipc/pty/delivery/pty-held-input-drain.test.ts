import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { TERMINAL_INPUT_CHUNK_MAX_BYTES } from '#shared/terminal/input/terminal-input'
import { setPtyHostBindings } from '../../../runtime/terminal/pty/pty-host-bindings'
import { disposePtyIpc } from '../register-handlers'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { ptyIncarnationById, ptyOwnership } from '../../../providers/pty/ownership-state'
import { disposeActivePtyWindowHolders, movePtyToWindow } from './pty-window-holder'
import { createPtyWriteInput } from './write-input'
import { FakeWindow, setupHarness } from './pty-window-holder-test-harness'

describe('pty-held-input-drain', () => {
  const originalLocalProvider = getLocalPtyProvider()

  beforeEach(() => {
    ptyOwnership.clear()
    ptyIncarnationById.clear()
  })

  afterEach(() => {
    disposePtyIpc()
    disposeActivePtyWindowHolders()
    setLocalPtyProvider(originalLocalProvider)
    setPtyHostBindings({})
    ptyOwnership.clear()
    ptyIncarnationById.clear()
  })

  it('preserves held inputKind per segment and settles accepted segments only after real delivery', async () => {
    const windowB = new FakeWindow()
    const recordedInputs: { id: string; inputKind: string; data: string }[] = []
    let inputPaused = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime stub implements only the terminal input methods invoked by writePtyInput.
    const runtime = {
      parts: {
        records: {
          ptysById: new Map(),
          terminalRunFacts: {
            recordInput: (id: string, inputKind: string, data: string) => {
              recordedInputs.push({ id, inputKind, data })
            }
          }
        },
        agents: {
          claimStartupDialogChoice: () => true,
          tuiIdleEvidenceSource: { readCaughtUpRuledScreen: () => null }
        },
        output: { observeClaudeTerminalEvidence: () => {} },
        views: {
          getDriver: () => ({ kind: inputPaused ? 'mobile' : 'desktop' }),
          noteRemoteDesktopHostInput: () => {}
        }
      }
    } as unknown as OrcaRuntimeService
    const { fakeProvider, session } = setupHarness([windowB], { runtime })
    ptyOwnership.set('pty-1', LOCAL_EXECUTION_HOST_ID)
    ptyOwnership.set('pty-2', LOCAL_EXECUTION_HOST_ID)

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const largePaste = 'P'.repeat(TERMINAL_INPUT_CHUNK_MAX_BYTES + 250)
      const settlements: { ackId: string; accepted: boolean }[] = []
      const settledAll = new Promise<void>((resolve) => {
        expect(
          movePtyToWindow('pty-1', windowB.asDelivery(), {
            heldInput: [
              { data: '\x1b[1;1R', inputKind: 'query-reply' },
              {
                data: largePaste,
                inputKind: 'launch',
                ackId: 'ack-paste',
                onSettled: (accepted) => {
                  settlements.push({ ackId: 'ack-paste', accepted })
                }
              },
              {
                data: '\r',
                inputKind: 'driving',
                ackId: 'ack-enter',
                onSettled: (accepted) => {
                  settlements.push({ ackId: 'ack-enter', accepted })
                  resolve()
                }
              }
            ]
          })
        ).toBe(true)
      })

      // Multi-chunk paste yields across setImmediate; ack-paste must NOT settle synchronously before all chunks write.
      expect(settlements).toEqual([])
      await settledAll
      expect(settlements).toEqual([
        { ackId: 'ack-paste', accepted: true },
        { ackId: 'ack-enter', accepted: true }
      ])
      expect(recordedInputs).toEqual([
        { id: 'pty-1', inputKind: 'query-reply', data: '\x1b[1;1R' },
        { id: 'pty-1', inputKind: 'launch', data: largePaste },
        { id: 'pty-1', inputKind: 'driving', data: '\r' }
      ])

      // Refused write settles false instead of reporting accepted.
      fakeProvider.state.refuseWrites = true
      const refusedSettlements: boolean[] = []
      expect(
        movePtyToWindow('pty-2', windowB.asDelivery(), {
          heldInput: [
            {
              data: 'prompt\r',
              inputKind: 'launch',
              ackId: 'ack-refused',
              onSettled: (accepted) => refusedSettlements.push(accepted)
            }
          ]
        })
      ).toBe(true)
      fakeProvider.state.refuseWrites = false
      expect(refusedSettlements).toEqual([false])

      // Missing provider settles false.
      const missingSettlements: boolean[] = []
      expect(
        movePtyToWindow('pty-missing', windowB.asDelivery(), {
          heldInput: [
            {
              data: 'prompt\r',
              inputKind: 'driving',
              ackId: 'ack-missing',
              onSettled: (accepted) => missingSettlements.push(accepted)
            }
          ]
        })
      ).toBe(true)
      expect(missingSettlements).toEqual([false])

      // Paused input settles false.
      inputPaused = true
      const pausedSettlements: boolean[] = []
      expect(
        movePtyToWindow('pty-2', windowB.asDelivery(), {
          heldInput: [
            {
              data: 'paused\r',
              inputKind: 'driving',
              ackId: 'ack-paused',
              onSettled: (accepted) => pausedSettlements.push(accepted)
            }
          ]
        })
      ).toBe(true)
      inputPaused = false
      expect(pausedSettlements).toEqual([false])

      fakeProvider.provider.writeNumbered = () => undefined
      const { writeNumbered } = createPtyWriteInput(session)
      const key = { id: 'pty-1', data: '\x03', stream: 'owner', shell: 's', seq: 1 }
      const resend = () => writeNumbered({ ...key, inputKind: 'driving', resumed: true }, () => {})
      resend()
      resend()
      expect(recordedInputs.filter((input) => input.data === '\x03')).toHaveLength(1)
    } finally {
      warnSpy.mockRestore()
    }
  })
})
