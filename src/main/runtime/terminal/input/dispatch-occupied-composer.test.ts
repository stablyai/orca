import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

const RULE = '─'.repeat(80)
const composer = (text: string): string =>
  `\x1b[?2004h\x1b[2J\x1b[H● Ready.\r\n${RULE}\r\n❯ ${text}\x1b7\r\n${RULE}\r\n  ? for shortcuts\x1b8`

it.each([
  { holds: 'typed text', text: '/hel', refuse: true, pastes: false },
  { holds: 'a parked paste', text: '[Pasted text #1 +20 lines]', refuse: true, pastes: false },
  { holds: 'nothing', text: '', refuse: true, pastes: true },
  {
    holds: 'a dim suggestion',
    text: '\x1b7\x1b[2mTry "fix lint errors"\x1b[0m\x1b8',
    refuse: true,
    pastes: true
  },
  {
    holds: 'a suggestion painted without colors',
    text: '\x1b7Try "fix lint errors"\x1b8',
    refuse: true,
    pastes: true
  },
  { holds: 'typed text, sent without the refusal', text: '/hel', refuse: false, pastes: true }
])('a dispatch into a composer holding $holds pastes=$pastes', async ({ text, refuse, pastes }) => {
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'claude',
    getSize: () => ({ cols: 80, rows: 24 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the protected registration a spawned worker terminal goes through; no public seam exists.
  const internals = runtime as unknown as {
    registerPty: (ptyId: string, worktreeId: string) => void
    issuePtyHandle: (pty: unknown) => void
    ptysById: Map<string, unknown>
    handles: Map<string, unknown>
    readCurrentTerminalWaitScreen: (ptyId: string) => Promise<unknown>
  }
  internals.registerPty('pty-1', 'wt-1')
  runtime.onPtyData('pty-1', composer(text), 1)
  internals.issuePtyHandle(internals.ptysById.get('pty-1'))
  const [handle] = internals.handles.keys()
  await internals.readCurrentTerminalWaitScreen('pty-1')
  try {
    const sent = runtime.sendTerminalAgentPrompt(handle, 'Carry out the task.', {
      inputKind: 'orchestration',
      acceptQueued: true,
      observationTimeoutMs: 0,
      requestId: 'req-1',
      refuseComposerDraft: refuse
    })
    if (pastes) {
      await sent
      expect(writes[0]).toContain('Carry out the task.')
    } else {
      await expect(sent).rejects.toMatchObject({ code: 'agent_prompt_composer_not_empty' })
      expect(writes).toEqual([])
    }
  } finally {
    await runtime.onPtyExit('pty-1', 0)
  }
})
