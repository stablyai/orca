import { useEffect, useState } from 'react'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { GroupWorkspaceSource } from './BotGroupWorkspacePicker'
import { same, workspaceReadFailure, type Snapshot } from './bot-group-workspace-options'

export const localGroupWorkspaceSource: GroupWorkspaceSource = {
  confirmReplacement: true,
  async read(group) {
    if (group.hostId !== 'local') {
      throw new Error('offline')
    }
    const { callBotRpc } = await import('@/lib/bot-hosts')
    return callBotRpc<Snapshot>(group, 'bots.groups.workspace.read', { groupId: group.id })
  },
  async save(group, target, expected, readOnlySeats) {
    if (group.hostId !== 'local') {
      throw new Error('offline')
    }
    const { callBotRpc } = await import('@/lib/bot-hosts')
    const result = await callBotRpc<
      { revision: number; pendingStop?: boolean } | { conflict: true }
    >(group, 'bots.groups.workspace.save', {
      groupId: group.id,
      target,
      expected,
      ...(readOnlySeats ? { readOnlySeats } : {})
    }).catch(async (error) => {
      // Lost acknowledgement: read once and never redispatch the mutation.
      const saved = await localGroupWorkspaceSource.read(group)
      if (saved.pendingStop) {
        throw new Error('pending-stop')
      }
      if (
        saved.revision === expected + 1 &&
        same(saved.target, target) &&
        (!readOnlySeats ||
          JSON.stringify([...readOnlySeats].sort()) ===
            JSON.stringify([...(saved.readOnlySeats ?? [])].sort()))
      ) {
        return { revision: saved.revision }
      }
      throw error
    })
    if ('conflict' in result) {
      throw new Error('conflict')
    }
    if ('pendingStop' in result && result.pendingStop) {
      throw new Error('pending-stop')
    }
    return result.revision
  },
  async available(group) {
    if (group.hostId !== 'local') {
      return false
    }
    const snapshot = await localGroupWorkspaceSource.read(group)
    return snapshot.folders.length > 0 || !!snapshot.target
  }
}

export function useGroupWorkspaceSource(
  placeGroup: Pick<BotGroup, 'hostId' | 'id'> | undefined,
  requestedSource: GroupWorkspaceSource | undefined
) {
  const hostId = placeGroup?.hostId
  const groupId = placeGroup?.id
  const [available, setAvailable] = useState<{
    hostId: string
    groupId: string
    source: GroupWorkspaceSource
    fallback?: GroupWorkspaceSource
  }>()
  useEffect(() => {
    let current = true
    setAvailable(undefined)
    if (requestedSource?.available && hostId && groupId) {
      void requestedSource.available({ id: groupId, hostId }).then(
        (ready) => {
          if (ready && current) {
            setAvailable({ hostId, groupId, source: requestedSource })
          }
        },
        (error) => {
          const initialFailure = workspaceReadFailure(error)
          if (current && hostId === 'local' && initialFailure !== 'unsupported') {
            setAvailable({
              hostId,
              groupId,
              source: requestedSource,
              fallback: { ...requestedSource, initialFailure }
            })
          }
        }
      )
    }
    return () => {
      current = false
    }
  }, [requestedSource, hostId, groupId])
  if (!requestedSource?.available) {
    return requestedSource
  }
  return available &&
    available.hostId === hostId &&
    available.groupId === groupId &&
    available.source === requestedSource
    ? (available.fallback ?? requestedSource)
    : undefined
}
