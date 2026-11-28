import { useMemo } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'

/** What the composer knows about the chat behind it, for the session menu. */
export type NativeChatSessionMenuSource = {
  sessionId: string
  target: RuntimeClientTarget
  worktreeId?: string
  mcpPanel?: NativeChatStructuredComposerTransport['mcpPanel']
  sessionPending?: boolean
}

/** Stable across renders: the transport object changes per render, the fields the menu reads rarely do. */
export function useNativeChatSessionMenuSource(
  transport: NativeChatStructuredComposerTransport | null | undefined
): NativeChatSessionMenuSource | null {
  const sessionId = transport?.sessionId
  const environmentId = transport?.runtimeEnvironmentId ?? null
  const worktreeId = transport?.worktreeId
  const mcpPanel = transport?.mcpPanel
  const sessionPending = transport?.sessionPending === true
  return useMemo(
    () =>
      sessionId === undefined
        ? null
        : {
            sessionId,
            target: environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
            ...(worktreeId ? { worktreeId } : {}),
            ...(mcpPanel ? { mcpPanel } : {}),
            ...(sessionPending ? { sessionPending } : {})
          },
    [sessionId, environmentId, worktreeId, mcpPanel, sessionPending]
  )
}
