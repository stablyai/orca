import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { OrchestrationCompatibilityTerminalAuthority } from '../../../orchestration/terminal-authority/orchestration-compatibility-authority'
import { OrchestrationCallerVerifier } from '../../../orchestration/terminal-authority/verify-orchestration-compatibility-caller'
import { authorOf, type AuthorContext } from './owner-message-author'

const PANE = 'tab_a:leaf'
const TOKEN = 'launch-secret'
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const terminal = (
  terminalHandle: string,
  launchTokenHash: string | null
): OrchestrationCompatibilityTerminalAuthority => ({
  runtimeId: 'runtime',
  terminalHandle,
  ptyId: 'pty-1',
  worktreeId: 'wt-1',
  processIncarnation: 'pty-1:inc-1',
  paneKey: PANE,
  launchTokenHash,
  hostScope: { kind: 'local', hostId: 'local' }
})

function orcaWith(current: OrchestrationCompatibilityTerminalAuthority, restored: boolean) {
  const verifier = new OrchestrationCallerVerifier({
    getDispatchAuthority: (handle) => (handle === current.terminalHandle ? current : null),
    attestHookAuthority: ({ paneKey, launchTokenHash, terminalProvenance }) =>
      terminalProvenance === 'restored' && paneKey === PANE && launchTokenHash === hash(TOKEN)
        ? { paneKey, source: 'hydrated_commitment' }
        : null,
    paneOf: () => ({ paneKey: PANE, tabId: 'tab_a', recordedAtGraphSequence: 0 }),
    restoredAuthorityByPtyId: new Map(
      restored
        ? [
            [
              'pty-1',
              {
                ...terminal(current.terminalHandle, null),
                processIncarnation: 'pty-1:inc-1',
                paneKey: PANE
              }
            ]
          ]
        : []
    ),
    sshTerminals: new Map(),
    sshAttachments: new Map()
  })
  return (evidence: { terminalHandle: string; launchToken: string }): AuthorContext =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authorOf reads only these runtime parts.
    ({
      runtime: {
        parts: {
          orchestration: {
            verifyOrchestrationCompatibilityCaller: verifier.verify.bind(verifier)
          },
          records: {
            getTerminalHandleForPaneKey: () => current.terminalHandle,
            getPtyRecordForPaneKey: () => ({
              ptyId: 'pty-1',
              incarnationId: 'inc-1',
              connectionId: null,
              isWsl: false,
              wslDistro: null
            }),
            getTerminalWorktreeIdForPaneKey: () => 'wt-1'
          },
          agents: { readPaneAgentIdentity: () => null }
        }
      },
      caller: undefined,
      orchestrationCaller: undefined,
      orchestrationCompatibilityEvidence: { paneKey: PANE, ...evidence }
    }) as unknown as AuthorContext
}

let directory = ''
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-owner-author-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

it('keeps a terminal agent’s questions across an Orca restart and refuses a forged launch token', async () => {
  const path = join(directory, 'orchestration.db')
  const agent = { terminalHandle: 'term-1', launchToken: TOKEN }
  const forged = { terminalHandle: 'made-up', launchToken: 'forged' }
  const question = {
    kind: 'question' as const,
    title: 'Ship it?',
    body: 'secret',
    agent: null,
    model: null
  }

  const live = orcaWith(terminal('term-1', hash(TOKEN)), false)
  const before = new OrchestrationDb(path)
  const added = before.ownerMessages.add(await authorOf(live(agent)), question, 20)
  await expect(authorOf(live(forged))).rejects.toThrow('Only an agent')
  before.close()

  const restarted = orcaWith(terminal('term-2', null), true)
  await expect(authorOf(restarted(forged))).rejects.toThrow('Only an agent')
  const after = new OrchestrationDb(path)
  const asker = await authorOf(restarted(agent))
  expect(after.ownerMessages.listOf(asker, 'question').map((m) => m.body)).toEqual(['secret'])
  expect(after.ownerMessages.removeOwn(asker, 'question', added?.id ?? '')).toBe(true)
  after.close()
})
