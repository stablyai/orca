import { workspaceDraftRowKey } from './durable-draft-rows'

const namespace = 'chatAnnotations'

export function mobileNativeChatAnnotationsDeviceKey(hostId: string, worktreeId: string): string {
  return workspaceDraftRowKey(namespace, { hostId, worktreeId }, 'v1')
}

export function chatRecoveryDeviceKey(
  hostId: string,
  worktreeId: string,
  row: 'drafts' | 'annotations'
): string {
  return workspaceDraftRowKey(namespace, { hostId, worktreeId }, 'recovery:' + row)
}

export function isChatAnnotationKey(key: string): boolean {
  return key.startsWith(`draft:${namespace}:`)
}
