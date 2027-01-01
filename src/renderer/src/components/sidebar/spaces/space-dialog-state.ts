import { useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'
import type { Repo } from '#shared/repository/repo-types'
import type { Space } from '@/lib/spaces/space-layout'

export type SpaceDialogAction =
  | { kind: 'new'; repos: readonly Repo[] }
  | { kind: 'edit'; space: Space }

let action: SpaceDialogAction | null = null
const { subscribe, notify } = createListenerSet()

export function openSpaceDialog(next: SpaceDialogAction | null): void {
  action = next
  notify()
}

export const useSpaceDialog = (): SpaceDialogAction | null =>
  useSyncExternalStore(subscribe, () => action)
