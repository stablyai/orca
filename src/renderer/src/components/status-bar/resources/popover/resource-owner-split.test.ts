// A teammate's usage on this machine adds its own Teammates segment and leaves everything the owner
// saw before exactly as it was: the rows, the Orca / Agents / Other terminals split, and no segment
// at all when nothing is shared.
import { expect, it } from 'vitest'
import type { TeammateMemory } from '../../../../../../shared/diagnostics/process-stats-types'
import type { Translate } from '@/i18n/use-translate'
import { teammateResourceRows } from '../workspace-attribution/resource-teammate-rows'
import { requiresKillConfirmation } from '../session-actions/resource-session-kill-confirmation'

const MB = 1024 * 1024

const mate: TeammateMemory = {
  teammateId: 'usr_mate',
  name: 'Mate',
  cpu: 12,
  memory: 700 * MB,
  history: [],
  sessions: [{ sessionId: 'teammate-terminal:1', paneKey: null, pid: 9, cpu: 5, memory: 300 * MB }],
  chats: [{ agentSessionId: 'c', agent: 'claude', name: null, cpu: 7, memory: 400 * MB }]
}

it('maps teammates to unplaced rows whose terminals always require kill confirmation', () => {
  const t: Translate = (_key, fallback) => fallback
  const labeledMate: TeammateMemory = {
    ...mate,
    sessions: [
      { ...mate.sessions[0], label: 'Build' },
      { sessionId: 'teammate-terminal:2', paneKey: null, pid: 10, cpu: 0, memory: 0 }
    ]
  }
  const chatlessMate: TeammateMemory = {
    teammateId: 'usr_other',
    name: 'Other',
    cpu: 1,
    memory: 100 * MB,
    history: [],
    sessions: [
      { sessionId: 'teammate-terminal:3', paneKey: null, pid: 11, cpu: 1, memory: 100 * MB }
    ]
  }

  const [mateRow, otherRow] = teammateResourceRows([labeledMate, chatlessMate], t)
  expect(mateRow).toEqual({
    worktreeId: 'teammate:usr_mate',
    worktreeName: 'Mate',
    repoId: '',
    repoName: '',
    cpu: 12,
    memory: 700 * MB,
    history: [],
    hasLocalSamples: true,
    isRemote: false,
    unplaced: true,
    browsers: [],
    teammate: { name: 'Mate' },
    chats: mate.chats,
    sessions: [
      {
        sessionId: 'teammate-terminal:1',
        paneKey: null,
        pid: 9,
        label: 'Build',
        bound: true,
        agentOwnership: 'unknown',
        tabId: null,
        cpu: 5,
        memory: 300 * MB,
        hasLocalSamples: true,
        teammateName: 'Mate'
      },
      {
        sessionId: 'teammate-terminal:2',
        paneKey: null,
        pid: 10,
        label: 'Terminal',
        bound: true,
        agentOwnership: 'unknown',
        tabId: null,
        cpu: 0,
        memory: 0,
        hasLocalSamples: true,
        teammateName: 'Mate'
      }
    ]
  })
  expect(otherRow).not.toHaveProperty('chats')
  for (const session of [...mateRow.sessions, ...otherRow.sessions]) {
    expect(requiresKillConfirmation(session)).toBe(true)
  }
})
