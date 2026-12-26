import { useEffect, useState, type ReactNode } from 'react'
import * as z from 'zod'
import { ArrowRightLeft } from 'lucide-react-native'
import { ActionSheetModal, type ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { MobileSessionTab } from '../tabs/mobile-session-tabs'
import { errorMessage } from '../../../../src/shared/errors/error-message'

type MoveTarget = { id: string; name: string | null }

/** What a move carries: a native chat, a terminal pane running Claude or Codex, or a whole
 *  workspace with its chats and terminals. */
export type MobileChatMoveSource =
  | { kind: 'chat'; sessionId: string }
  | { kind: 'terminal'; paneKey: string; worktreeId: string }
  | { kind: 'workspace'; worktreeId: string }

export function mobileTabChatMoveSource(tab: MobileSessionTab | null): MobileChatMoveSource | null {
  return tab?.type === 'agent-session' ? { kind: 'chat', sessionId: tab.sessionId } : null
}

function sourceKey(source: MobileChatMoveSource | null): string | null {
  if (!source) {
    return null
  }
  if (source.kind === 'workspace') {
    return `workspace:${source.worktreeId}`
  }
  return source.kind === 'chat' ? `chat:${source.sessionId}` : `pane:${source.paneKey}`
}

const moveTargetsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.chat-move-targets',
    method: 'orchestration.workerMoveTargets',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'move-targets',
      z.object({ targets: z.array(z.object({ id: z.string(), name: z.string().nullable() })) })
    )
  })
)

const chatMoveWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.chat-move',
    method: 'orchestration.chatMove',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('chat-moved', z.object({ moved: z.literal(true) }).passthrough())
  })
)

const workspaceMoveWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'orchestration.workspace-move',
    method: 'orchestration.workspaceMove',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'workspace-moved',
      z.object({ moved: z.boolean(), warnings: z.array(z.string()) }).passthrough()
    )
  })
)

/** This host's own entry: the chat already runs here. */
const HERE = 'here'
const READ_OPTIONS = { timeoutMs: 5_000, budgetSpansConnect: true }
// A move packs, copies and rebuilds a worktree: minutes, not seconds.
const MOVE_OPTIONS = { timeoutMs: 600_000, failWhenDisconnected: true }
// A workspace move also moves each of its chats after the rebuild.
const WORKSPACE_MOVE_OPTIONS = { timeoutMs: 1_800_000, failWhenDisconnected: true }

/**
 * "Move to host…" for a chat: the phone's host seals it, rebuilds its worktree on the chosen paired
 * server and resumes the conversation there. Only where the host's worker fleet is on: its target
 * list answers nothing otherwise, and the row stays out.
 */
export function useMobileChatMove(args: {
  client: RpcClient | null
  source: MobileChatMoveSource | null
  showToast: (message: string) => void
  label?: string
  /** The picker's line on what moves and what stays. */
  pickerMessage?: string
  onMoved?: () => void
}): { actions: ActionSheetAction[]; sheet: ReactNode } {
  const t = useMobileTranslation()
  const { client, source, showToast, label, pickerMessage, onMoved } = args
  const [targets, setTargets] = useState<MoveTarget[] | null>(null)
  const [picking, setPicking] = useState<MobileChatMoveSource | null>(null)
  // The picker outlives the menu that opened it, so its targets stay while it shows.
  const key = sourceKey(picking ?? source)
  useEffect(() => {
    setTargets(null)
    if (!client || !key) {
      return
    }
    let cancelled = false
    void moveTargetsRead
      .request(client, {}, READ_OPTIONS)
      .then((reply) => moveTargetsRead.interpret(reply))
      .then((answer) => {
        if (!cancelled && answer) {
          setTargets(answer.targets.filter((target) => target.id !== HERE))
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [client, key])
  const move = async (to: MoveTarget, chat: MobileChatMoveSource): Promise<void> => {
    if (!client) {
      return
    }
    const name = to.name ?? to.id
    const workspace = chat.kind === 'workspace'
    const failed = (reason: string): string =>
      workspace
        ? t('session.chatMove.workspaceFailed', 'The workspace was not moved: {{reason}}', {
            reason
          })
        : t('session.chatMove.failed', 'The chat was not moved: {{reason}}', { reason })
    showToast(
      workspace
        ? t('session.chatMove.workspaceMoving', 'Moving the workspace to {{name}}…', { name })
        : t('session.chatMove.moving', 'Moving the chat to {{name}}…', { name })
    )
    try {
      const reply =
        chat.kind === 'workspace'
          ? await workspaceMoveWrite.request(
              client,
              { worktree: chat.worktreeId, to: to.id },
              WORKSPACE_MOVE_OPTIONS
            )
          : await chatMoveWrite.request(client, { source: chat, to: to.id }, MOVE_OPTIONS)
      if (!reply.ok) {
        showToast(failed(reply.error.message))
        return
      }
      onMoved?.()
      const moved = workspace
        ? t('session.chatMove.workspaceMoved', 'Workspace moved to {{name}}', { name })
        : t('session.chatMove.moved', 'Chat moved to {{name}}', { name })
      const warnings = workspaceMoveWarnings(reply.result)
      showToast(warnings.length > 0 ? `${moved}. ${warnings.join(' ')}` : moved)
    } catch (error) {
      showToast(failed(errorMessage(error)))
    }
  }
  const actions: ActionSheetAction[] =
    source && targets && targets.length > 0
      ? [
          {
            id: 'moveToHost',
            label: label ?? t('session.chatMove.moveToHost', 'Move to host…'),
            icon: ArrowRightLeft,
            closeBeforePress: true,
            onPress: () => setPicking(source)
          }
        ]
      : []
  const sheet = (
    <ActionSheetModal
      visible={picking !== null}
      title={
        picking?.kind === 'workspace'
          ? t('session.chatMove.pickHostWorkspace', 'Move this workspace to')
          : t('session.chatMove.pickHost', 'Move this chat to')
      }
      message={pickerMessage}
      actions={(targets ?? []).map((target) => ({
        id: target.id,
        label: target.name ?? target.id,
        closeBeforePress: true,
        onPress: () => {
          const chat = picking
          setPicking(null)
          if (chat) {
            void move(target, chat)
          }
        }
      }))}
      onClose={() => setPicking(null)}
    />
  )
  return { actions, sheet }
}

function workspaceMoveWarnings(value: unknown): string[] {
  if (!value || typeof value !== 'object' || !('warnings' in value)) {
    return []
  }
  const warnings: unknown = value.warnings
  return Array.isArray(warnings)
    ? warnings.filter((warning): warning is string => typeof warning === 'string')
    : []
}
