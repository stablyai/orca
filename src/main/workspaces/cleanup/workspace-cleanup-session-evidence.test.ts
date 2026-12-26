import { describe, expect, it } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readCleanupSession, readCleanupSessions } from './workspace-cleanup-session-evidence'

const WORKSPACE = '::workspace:11111111-1111-4111-8111-11111111111'

// A missed saved agent lets cleanup delete a workspace whose agent still waits for its user.
describe('saved agent lookup before a workspace is removed', () => {
  it.each([
    ['same id', 'r::/home/u/wt', 'r::/home/u/wt', true],
    ['trailing slash', 'r::/home/u/wt/', 'r::/home/u/wt', true],
    ['Windows case and separators', 'r::C:\\Work\\WT', 'r::c:/work/wt', true],
    ['Windows trailing backslash', 'r::C:\\Work\\wt\\', 'r::C:/Work/wt', true],
    ['decomposed accent', 'r::/home/cafe\u0301', 'r::/home/caf\u00e9', true],
    ['Kelvin sign', 'r::C:/wor\u212a', 'r::C:/work', true],
    ['WSL alias', 'r::\\\\wsl$\\Ubuntu\\home\\wt', 'r:://wsl.localhost/ubuntu/home/wt', true],
    ['folder workspace', `r::/home/u/${WORKSPACE}1`, `r::/home/u${WORKSPACE}1`, true],
    ['its folder sibling', `r::/home/u${WORKSPACE}2`, `r::/home/u${WORKSPACE}1`, false],
    ['POSIX case', 'r::/home/u/WT', 'r::/home/u/wt', false],
    ['another repo', 'r2::/home/u/wt', 'r::/home/u/wt', false]
  ])('%s', (_name, savedId, worktreeId, found) => {
    const record: SleepingAgentSessionRecord = {
      paneKey: 'tab-1:pane-1',
      worktreeId: savedId,
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'session-a' },
      prompt: '',
      state: 'waiting',
      origin: 'quit',
      updatedAt: 42,
      capturedAt: 99
    }
    const store = partialRuntimeStore({
      getWorkspaceSession: () => ({
        ...getDefaultWorkspaceSession(),
        sleepingAgentSessionsByPaneKey: { [record.paneKey]: record }
      })
    })
    const runtime = new OrcaRuntimeService(store)
    const expected = { dirtyEditor: false, savedAgentTurnAt: found ? 42 : undefined }
    expect(readCleanupSession(store, runtime, worktreeId)).toEqual(expected)
    expect(readCleanupSessions(store, runtime)(worktreeId)).toEqual(expected)
  })
})
