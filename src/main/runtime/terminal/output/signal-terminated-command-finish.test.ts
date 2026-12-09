import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

/** Records what a finished command mark asks of the agent exit paths, without running them. */
class MarkRecordingRuntime extends OrcaRuntimeService {
  readonly retired: [string, boolean | undefined][] = []
  readonly rechecked: string[] = []

  protected override retirePtyAgentLaunchAuthority(ptyId: string, confirmedExit?: boolean): void {
    this.retired.push([ptyId, confirmedExit])
  }

  protected override async recheckHookAgentPresenceForPty(ptyId: string): Promise<null> {
    this.rechecked.push(ptyId)
    return null
  }
}

function finishCommand(exitCode: number | null): MarkRecordingRuntime {
  const runtime = new MarkRecordingRuntime()
  runtime.emitDaemonPtyTransientFact('pty-1', { kind: 'command-finished', exitCode })
  return runtime
}

// A host power-off SIGTERMs the agent seconds before the host itself dies (#9827): its shell's
// mark then reports 143. That is no user exit, so the mark must not prove one.
describe('a command mark whose exit status says a signal ended it', () => {
  it.each([129, 137, 143])('proves no agent exit for %i', (exitCode) => {
    const runtime = finishCommand(exitCode)
    expect(runtime.retired).toEqual([['pty-1', false]])
    expect(runtime.rechecked).toEqual([])
  })

  it.each([0, 1, 130, null])('still proves the exit for %s', (exitCode) => {
    const runtime = finishCommand(exitCode)
    expect(runtime.retired).toEqual([['pty-1', true]])
    expect(runtime.rechecked).toEqual(['pty-1'])
  })
})
