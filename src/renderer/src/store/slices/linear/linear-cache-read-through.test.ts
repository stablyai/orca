import { afterEach, expect, it, vi } from 'vitest'
import { createStore } from 'zustand'
import type { LinearTeam } from '../../../../../shared/linear/workspace-types'
import type { AppState } from '../../types'
import { createLinearSlice } from './linear'

afterEach(() => vi.unstubAllGlobals())

it('never lets a slow earlier read overwrite a newer forced read', async () => {
  const replies: ((teams: LinearTeam[]) => void)[] = []
  vi.stubGlobal('window', {
    api: { linear: { listTeams: () => new Promise((resolve) => replies.push(resolve)) } }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Linear team read touches only this slice and the empty settings.
  const store = createStore<AppState>()((...args) => createLinearSlice(...args) as AppState)
  const team = (name: string): LinearTeam => ({ id: name, name, key: name })

  const slow = store.getState().listLinearTeams('workspace-1')
  const forced = store.getState().listLinearTeams('workspace-1', { force: true })
  replies[1]([team('new')])
  await forced
  replies[0]([team('old')])
  await slow

  expect(store.getState().getCachedLinearTeams('workspace-1')).toEqual([
    { id: 'new', name: 'new', key: 'new' }
  ])
})
