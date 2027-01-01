import { useCallback } from 'react'
import { useFocusEffect } from 'expo-router'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type WorkspacePlace = {
  hostId: string
  worktreeId: string
  executionHost: ExecutionHostId | undefined
}

// Keyed by screen: one of the same workspace can come in front before the other has left it.
const inFront = new Map<object, string>()

const placeKey = ({ hostId, worktreeId, executionHost }: WorkspacePlace): string =>
  JSON.stringify([hostId, executionHost ?? null, worktreeId])

/** A workspace screen's side: says whose it is while it is in front. */
export function useMarkWorkspaceInFront({
  hostId,
  worktreeId,
  executionHost
}: WorkspacePlace): void {
  useFocusEffect(
    useCallback(() => {
      const screen = {}
      inFront.set(screen, placeKey({ hostId, worktreeId, executionHost }))
      return () => void inFront.delete(screen)
    }, [hostId, worktreeId, executionHost])
  )
}

/** Whether any screen of this workspace is in front: its session, Items, files or changes. */
export function isWorkspaceInFront(place: WorkspacePlace): boolean {
  return [...inFront.values()].includes(placeKey(place))
}
