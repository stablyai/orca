import { describe, expect, it, vi } from 'vitest'
import {
  ClaudeJournaledSubagents,
  type ClaudeJournalSnapshot
} from './claude-subagent-journaled-identities'

// Guards #39958 / STA-14612: unkeyed saved parent lookup must stay O(1) across N=64 and 10N=640 saved runs.
describe('ClaudeJournaledSubagents.parent performance contract', () => {
  it('resolves latest saved parent in O(1) without scanning runs at N=64 and 10N=640', () => {
    const measureParentScans = (savedRuns: number) => {
      const snapshot: ClaudeJournalSnapshot = {
        canonicalByToolUse: [['run-0', 'owner']],
        attemptByAgent: [['owner', savedRuns]],
        parents: [
          [
            'owner',
            Array.from({ length: savedRuns }, (_, i) => [
              `run-${i}`,
              {
                agentId: 'owner',
                producerKind: 'agent',
                parentAgentId: i === savedRuns - 1 ? 'latest-ancestor' : 'earlier-ancestor'
              }
            ])
          ]
        ],
        backgrounds: [],
        subagents: ['owner'],
        backgroundSubagents: [],
        threadGoal: { goal: null, row: null }
      }
      const identities = new ClaudeJournaledSubagents(() => snapshot)
      // Warm snapshot reading before counting lookup scans.
      expect(identities.parent('owner', 'run-0')).toBe('earlier-ancestor')

      const origValues = Map.prototype.values
      let scannedEntries = 0
      const valuesSpy = vi.spyOn(Map.prototype, 'values').mockImplementation(function (
        this: Map<unknown, unknown>
      ) {
        const iter = origValues.call(this)
        if (this.size !== savedRuns) {
          return iter
        }
        return (function* (): MapIterator<unknown> {
          for (const value of iter) {
            scannedEntries += 1
            yield value
          }
          return undefined
        })()
      })
      try {
        let resolved: string | undefined
        for (let i = 0; i < 10; i++) {
          resolved = identities.parent('owner')
        }
        return { resolved, scannedEntries }
      } finally {
        valuesSpy.mockRestore()
      }
    }

    expect(measureParentScans(64)).toEqual({ resolved: 'latest-ancestor', scannedEntries: 0 })
    expect(measureParentScans(640)).toEqual({ resolved: 'latest-ancestor', scannedEntries: 0 })
  })
})
