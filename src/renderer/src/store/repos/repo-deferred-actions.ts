import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import { createRepoAddActions } from './repo-add-actions'
import { createRepoUpdateActions } from './repo-update'
import { createProjectHostSetupActions } from '../projects/project-host-setup-actions'
import { createProjectUpdateActions } from '../projects/project-update'
import { createProjectGroupMutationActions } from '../project-groups/project-group-mutations'
import { createRemoveProjectBody } from './repo-removal'

/** Async repo/project actions loaded on first use; createRepoSlice wires them through createLazyActionGroup. */
export function createDeferredRepoActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
) {
  return {
    ...createRepoAddActions(set, get),
    ...createRepoUpdateActions(set, get),
    ...createProjectHostSetupActions(set, get),
    ...createProjectUpdateActions(set, get),
    ...createProjectGroupMutationActions(set, get),
    ...createRemoveProjectBody(set, get)
  }
}
