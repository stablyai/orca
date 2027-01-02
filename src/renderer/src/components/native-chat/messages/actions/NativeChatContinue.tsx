import { useState } from 'react'
import { useAppStore } from '@/store'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { findStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { GitBranch } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { ContinueChatPicker, type ContinueCatalog, type ContinueChoice } from './ContinueChatPicker'
import { readContinueCatalog, resolveContinueDestination } from './native-chat-continue-target'
import type { NativeChatForkRowAction } from './use-native-chat-fork'

export function NativeChatContinue({
  source,
  itemId,
  fork
}: {
  source: NonNullable<NativeChatForkRowAction['continueFrom']>
  itemId: string
  fork: NativeChatForkRowAction
}) {
  const t = useTranslate()
  const [catalog, setCatalog] = useState<ContinueCatalog>()
  const [busy, setBusy] = useState(false)
  function choose() {
    try {
      setCatalog(readContinueCatalog(source.worktreeId))
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t('chat.continue.loadFailed', 'Could not load workspaces.')
      )
    }
  }
  async function proceed(choice: ContinueChoice, moveTab: boolean) {
    if (!catalog || busy) {
      return
    }
    setBusy(true)
    async function copy(current: ContinueCatalog) {
      const workspaceId = await resolveContinueDestination(current, choice)
      const result = await fork.request(itemId, undefined, workspaceId)
      if (!result?.chat) {
        if (choice.kind !== 'workspace') {
          throw new Error(
            t(
              'chat.continue.afterCreate',
              'The worktree was created. Check Session History before trying again with Existing workspace.'
            )
          )
        }
        if (!result) {
          throw new Error(t('chat.continue.wait', 'Wait for the chat to finish, then try again.'))
        }
        return
      }
      const { sessionId } = result.chat
      setCatalog(undefined)
      const opened = await openDesktopStructuredSession(
        {
          kind: 'history',
          structuredSession: { sessionId, workspaceId },
          agent: result.chat.agent
        },
        { target: { kind: 'local' }, retry: 'open', allowPairedRedirect: false }
      ).catch(() => {
        toast.error(
          t(
            'chat.continue.openFailed',
            'The copy was created. Open it from Session History in the destination workspace.'
          )
        )
      })
      if (
        moveTab &&
        opened?.kind === 'opened' &&
        opened.target.worktreeId === workspaceId &&
        opened.tab.sessionId === sessionId &&
        sessionId !== source.sessionId
      ) {
        if (opened.tab.inOwnerWindow) {
          toast.info(
            t(
              'chat.continue.otherWindow',
              'Orca asked another window to open the copy. The original tab stayed open because Orca could not confirm the copy opened.'
            )
          )
          return
        }
        const tab = findStructuredAgentSessionTab(useAppStore.getState().unifiedTabsByWorktree, {
          workspaceId: source.worktreeId,
          sessionId: source.sessionId,
          target: { kind: 'local' }
        })
        if (tab?.id === source.tabId && !tab.isPinned) {
          dispatchWorkspaceTabCommand({
            type: 'close',
            target: { kind: 'tab', worktreeId: source.worktreeId, tabId: tab.id },
            skipEmptyCheck: true
          })
        } else {
          toast.info(
            t('chat.continue.kept', 'The original tab changed or is pinned, so it was left open.')
          )
        }
      }
    }
    await copy(catalog).finally(() => setBusy(false))
  }
  const title = t('chat.continue.title', 'Continue in…')
  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="chat-ghost"
        onClick={choose}
        disabled={fork.pendingItemId !== null || busy}
      >
        <GitBranch className="size-3.5" />
        {title}
      </Button>
      {catalog && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) {
              setCatalog(undefined)
            }
          }}
        >
          <DialogContent surface="security" scrollable showCloseButton={!busy}>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {t(
                  'chat.continue.description',
                  'Copy this conversation to another local workspace. The new chat starts in Ask mode and receives the saved context when you send your next message.'
                )}
              </DialogDescription>
            </DialogHeader>
            <ContinueChatPicker
              catalog={catalog}
              onContinue={proceed}
              onCancel={() => setCatalog(undefined)}
            />
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
