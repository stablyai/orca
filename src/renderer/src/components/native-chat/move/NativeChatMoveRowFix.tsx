import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useServerUpdatable } from '@/components/bots/create/bot-create-server-accounts'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { resolveProjectCloneUrlPrefill } from '@/lib/workspace/creation/project-clone-url-prefill'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { HOST_ACCOUNT_SIGN_IN_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/account-runtime-capabilities'
import type { MovableChat } from './native-chat-move-context'
import type { ChatMoveReason } from './native-chat-move-words'
import type { MoveComputer } from './use-chat-move-computers'

const SetProjectLocationDialog = lazyWithRetry(
  () =>
    import('@/components/new-workspace/project-location/SetProjectLocationDialog').then(
      (module) => ({ default: module.SetProjectLocationDialog })
    ),
  { reloadKey: 'set-project-location-dialog' }
)

type Fix = readonly [label: string, run: () => void]

/** The one thing that helps, after the reason; it shows with the pointer or focus on the row. */
export function NativeChatMoveRowFix({
  reason,
  environmentId,
  chat,
  onConnect,
  onLocate,
  onAskAgain,
  onClose
}: {
  reason: MoveComputer['reason']
  environmentId: string
  chat: MovableChat
  onConnect: () => void
  onLocate: () => void
  onAskAgain: () => void
  onClose: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const old = reason === 'needs-update'
  const updatable = useServerUpdatable()(environmentId)
  useEffect(() => {
    if (old) {
      void appStoreActions.refreshRemoteServerUpdates()
    }
  }, [old])
  const signsIn = useSignInSupported(environmentId, chat)
  const location: Fix = [
    t('auto.components.NewWorkspaceComposerCard.setLocation', 'Set project location'),
    onLocate
  ]
  const fixes: Partial<Record<ChatMoveReason, Fix | false>> = {
    offline: [t('components.native-chat.move.connect', 'Connect'), onConnect],
    'needs-update': updatable && [
      t('components.native-chat.move.update', 'Update'),
      () => {
        onClose()
        appStoreActions.setRemoteServerUpdateDialogOpen(true)
      }
    ],
    'project-missing': location,
    'project-ambiguous': location,
    'signed-out': signsIn && [
      t('components.native-chat.move.signIn', 'Sign in'),
      () => {
        onClose()
        appStoreActions.openSettingsTarget({
          pane: 'accounts',
          repoId: null,
          sectionId: `accounts-${chat.agent}`,
          hostScope: { kind: 'environment', environmentId },
          intent: 'native-accounts'
        })
        appStoreActions.openSettingsPage()
      }
    ],
    invalid: [t('components.native-chat.move.tryAgain', 'Try again'), onAskAgain]
  }
  const fix = reason && fixes[reason]
  return fix ? (
    <>
      {' '}
      <span className="opacity-0 focus-within:opacity-100 group-hover/computer:opacity-100 pointer-coarse:opacity-100">
        <Button type="button" variant="link-underlined-muted" size="inlineText" onClick={fix[1]}>
          {fix[0]}
        </Button>
      </span>
    </>
  ) : null
}

function useSignInSupported(environmentId: string, { agent }: MovableChat): boolean {
  const [target] = useState(() => ({ kind: 'environment' as const, environmentId }))
  const support = useStructuredAgentSessionHostCapabilityState(
    target,
    HOST_ACCOUNT_SIGN_IN_RUNTIME_CAPABILITY
  )
  return (agent === 'claude' || agent === 'codex') && support === 'supported'
}

export function NativeChatMoveSetLocation({
  computer: { hostId, label },
  repoId,
  onClose,
  onReady
}: {
  computer: MoveComputer
  repoId: string | undefined
  onClose: () => void
  onReady: () => void
}): React.JSX.Element | null {
  const [{ project, cloneUrl }] = useState(() => {
    const { projects, repos } = useAppStore.getState()
    const found = projects.find((entry) => repoId && entry.sourceRepoIds.includes(repoId))
    return {
      project: found,
      cloneUrl: resolveProjectCloneUrlPrefill(projects, repos, found?.id ?? null)
    }
  })
  return project ? (
    <Suspense fallback={null}>
      <SetProjectLocationDialog
        option={{
          id: `move:${hostId}`,
          kind: 'needs-setup',
          projectId: project.id,
          hostId,
          label,
          detail: '',
          isAvailable: true,
          attention: false,
          canSetLocation: true
        }}
        projectName={project.displayName}
        projectKind="git"
        defaultCloneUrl={cloneUrl}
        onClose={onClose}
        onReady={onReady}
      />
    </Suspense>
  ) : null
}
