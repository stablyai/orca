import { useState } from 'react'
import { errorMessage } from '#shared/errors/error-message'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { HostCombobox } from '@/components/host-picker/HostCombobox'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import {
  copyChatToHost,
  listCopyChatHosts,
  listHostWorkspaces,
  type CopyChatToHostRequest
} from '@/lib/agent-session/copy-to-host/copy-chat-to-host'
import { resumeAiVaultSessionInNewChat } from '@/lib/agent-session/resume/history/ai-vault-session-resume-in-chat-launch'
import { aiVaultSessionCwdInWorkspace } from '../../right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat'
import { resolveAiVaultTargetWorkspacePath } from '@/lib/agent-session/resume/history/ai-vault-session-launch-target'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'

export default function CopyChatToHostDialog(): React.JSX.Element {
  const t = useTranslate()
  const [{ request, hostLabel, workspaces, matched }] = useState(() => {
    const state = useAppStore.getState()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the Copy to host menu opens this modal, with this shape.
    const request = state.modalData as unknown as CopyChatToHostRequest
    const workspaces = listHostWorkspaces(state, request.targetHostId)
    const sourcePath = resolveAiVaultTargetWorkspacePath(
      state,
      request.worktreeId,
      request.sourceHostId
    )
    // The same folder, else the nearest workspace that contains it.
    const matched = workspaces
      .filter((workspace) => aiVaultSessionCwdInWorkspace(sourcePath, workspace.path) !== null)
      .sort((left, right) => right.path.length - left.path.length)[0]
    const hostLabel =
      listCopyChatHosts(state, request.sourceHostId, request.agent).hosts.find(
        (host) => host.id === request.targetHostId
      )?.label ?? ''
    return { request, hostLabel, workspaces, matched }
  })
  const [workspaceId, setWorkspaceId] = useState(matched?.id ?? '')
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const copying = progress !== null
  const close = (): void => {
    if (!copying) {
      appStoreActions.closeModal()
    }
  }
  const copy = async (): Promise<void> => {
    setProgress(0)
    setError(null)
    try {
      const sessionId = await copyChatToHost(request, workspaceId, setProgress)
      appStoreActions.closeModal()
      toast.success(
        t(
          'components.tab.bar.copyChatToHost.copied',
          "Copied to {{host}}. It is also listed in that host's Session History.",
          { host: hostLabel }
        )
      )
      await resumeAiVaultSessionInNewChat(
        { executionHostId: request.targetHostId, sessionId, prepared: true },
        request.agent,
        workspaceId,
        createNonSecureContextUuid()
      )
    } catch (caught) {
      setProgress(null)
      setError(errorMessage(caught))
    }
  }
  const workspaceLabel = t('components.tab.bar.copyChatToHost.workspace', 'Workspace')
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t('components.tab.bar.copyChatToHost.title', 'Copy chat to {{host}}', {
              host: hostLabel
            })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.tab.bar.copyChatToHost.notice',
              'Only the conversation is copied, not files or uncommitted changes. The original chat stays as it is.'
            )}
          </DialogDescription>
        </DialogHeader>
        {workspaces.length > 0 ? (
          <HostCombobox
            value={workspaceId}
            onChange={setWorkspaceId}
            disabled={copying}
            ariaLabel={workspaceLabel}
            placeholder={t(
              'components.tab.bar.copyChatToHost.selectWorkspace',
              'Select a workspace'
            )}
            searchPlaceholder={t(
              'components.tab.bar.copyChatToHost.searchWorkspaces',
              'Search workspaces…'
            )}
            options={workspaces.map((workspace) => ({
              id: workspace.id,
              label: workspace.path,
              detail: workspace.name
            }))}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            {t(
              'components.tab.bar.copyChatToHost.noWorkspaces',
              'No workspaces on this host. Add a project there first.'
            )}
          </p>
        )}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {t('components.tab.bar.copyChatToHost.failed', 'Could not copy this chat: {{reason}}', {
              reason: error
            })}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={close} disabled={copying}>
            {t('components.tab.bar.copyChatToHost.cancel', 'Cancel')}
          </Button>
          <Button type="button" onClick={() => void copy()} disabled={!workspaceId || copying}>
            {progress === null
              ? t('components.tab.bar.copyChatToHost.copy', 'Copy')
              : t('components.tab.bar.copyChatToHost.copying', 'Copying… {{percent}}%', {
                  percent: Math.round(progress * 100)
                })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
