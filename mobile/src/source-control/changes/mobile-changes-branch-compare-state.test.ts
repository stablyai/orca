import { expect, it } from 'vitest'
import type { BranchCompareOutcome } from '../branches/mobile-branch-compare-outcome'
import {
  resolveChangesBranchCompareState,
  type ChangesCompareSnapshot
} from './mobile-changes-branch-compare-state'

it('never exposes the previous comparison after a different branch or base fails to load', () => {
  const previous: ChangesCompareSnapshot = {
    key: 'topic-a@head-a:origin/main',
    outcome: {
      kind: 'ready',
      result: {
        summary: {
          status: 'ready',
          baseRef: 'origin/main',
          headOid: 'head-a',
          mergeBase: 'merge-base',
          changedFiles: 1
        },
        entries: [{ path: 'previous.ts', status: 'modified' }]
      }
    }
  }
  const failure: BranchCompareOutcome = { kind: 'failed', message: 'Base ref unavailable' }
  const resolve = (key: string, current?: BranchCompareOutcome) =>
    resolveChangesBranchCompareState({
      key,
      current,
      previous,
      loading: true,
      folderProject: false
    })

  expect(resolve('topic-b@head-b:origin/main', failure)).toEqual({
    kind: 'error',
    message: 'Base ref unavailable'
  })
  expect(resolve('topic-a@head-a:origin/release')).toEqual({ kind: 'loading' })
  expect(resolve('topic-a@head-a:origin/release', failure)).toEqual({
    kind: 'error',
    message: 'Base ref unavailable'
  })
  expect(resolve(previous.key)).toMatchObject({
    kind: 'ready',
    result: { entries: [{ path: 'previous.ts' }] }
  })
  expect(resolve(previous.key, failure)).toEqual({
    kind: 'error',
    message: 'Base ref unavailable'
  })
})
