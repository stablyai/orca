import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { ComposerForkPushWarning } from '../new-workspace/branch-selection/ComposerForkPushWarning'
import { ComposerSubmitNotice } from '../new-workspace/composer/ComposerSubmitNotice'
import type { NewWorkspaceComposerCardProps } from '../new-workspace/composer/new-workspace-composer-card-props'
import type { StartPageComposerProps } from './start-page-composer-props'
import { focusStartPageField } from './start-page-focus'

export type StartPageHost = { name: string; status: string; connect: string }

/** The lines under the chips: what the choices above need, and why Create cannot go ahead. */
export function StartPageNotices({
  host,
  projectErrorId,
  disabledReason,
  disabledReasonId,
  startsThread,
  namesWorktree,
  onUseNewWorkspace,
  createError,
  ...props
}: Pick<
  NewWorkspaceComposerCardProps,
  | 'projectError'
  | 'projectOptions'
  | 'emptyProjectMessage'
  | 'ephemeralVmRecipeError'
  | 'selectedRepoRequiresConnection'
  | 'selectedRepoConnectionId'
  | 'selectedRepoSshStatus'
  | 'selectedRepoConnectInProgress'
  | 'onConnectSelectedRepo'
  | 'startFromResetHint'
  | 'forkPushWarning'
  | 'canReuseSelectedBranch'
  | 'reuseEligibleBranch'
  | 'onOpenSelectedBranchWorkspace'
  | 'createError'
> &
  Pick<StartPageComposerProps, 'startsThread' | 'onUseNewWorkspace' | 'noProject'> & {
    host: StartPageHost
    namesWorktree: boolean
    projectErrorId: string
    disabledReason: string | undefined
    disabledReasonId: string
  }): React.JSX.Element {
  const t = useTranslate()
  const projectless = props.noProject?.selected === true
  return (
    <div className="flex min-w-0 flex-col gap-1.5 empty:hidden [&>[role=alert]]:px-3.5 [&>p]:px-3.75">
      {props.projectError && !projectless ? (
        <Hint id={projectErrorId} tone="error">
          {props.projectError}
        </Hint>
      ) : !projectless && props.projectOptions?.length === 0 ? (
        <Hint id={projectErrorId}>
          {props.emptyProjectMessage ??
            t(
              'auto.components.NewWorkspaceComposerCard.addProjectBeforeWorkspace',
              'Add a project before creating a workspace.'
            )}
        </Hint>
      ) : null}
      {props.ephemeralVmRecipeError && !projectless ? (
        <Hint tone="error">{props.ephemeralVmRecipeError}</Hint>
      ) : null}
      {props.selectedRepoRequiresConnection && props.selectedRepoConnectionId && !projectless ? (
        <Hint
          status
          action={
            props.selectedRepoConnectInProgress
              ? t('auto.components.NewWorkspaceComposerCard.f660aa1454', 'Connecting')
              : host.connect
          }
          busy={props.selectedRepoConnectInProgress}
          onAction={() => void props.onConnectSelectedRepo()}
        >
          {(props.selectedRepoSshStatus ?? 'disconnected') === 'disconnected'
            ? t('startPage.disconnected', '{{name}} is disconnected.', { name: host.name })
            : host.status}
        </Hint>
      ) : null}
      {onUseNewWorkspace ? (
        <Hint
          action={
            namesWorktree
              ? t('startPage.useNewWorktree', 'Use a new worktree')
              : t('startPage.useNewWorkspace', 'Use a new workspace')
          }
          onAction={(event) => {
            const page = event.currentTarget.closest('[data-start-page]')
            onUseNewWorkspace()
            // This line goes away with the choice, and the name comes next.
            requestAnimationFrame(() => focusStartPageField(page))
          }}
        >
          {t('startPage.threadWorking', 'Another thread is working here.')}
        </Hint>
      ) : null}
      {!startsThread && props.canReuseSelectedBranch && props.onOpenSelectedBranchWorkspace ? (
        <Hint
          action={t(
            'auto.components.NewWorkspaceComposerCard.openExistingWorkspace',
            'Open existing workspace'
          )}
          onAction={props.onOpenSelectedBranchWorkspace}
        >
          {t('startPage.branchInUse', 'A workspace already has {{branch}}.', {
            branch: props.reuseEligibleBranch ?? ''
          })}
        </Hint>
      ) : null}
      {!startsThread && props.startFromResetHint ? <Hint>{props.startFromResetHint}</Hint> : null}
      {!startsThread && props.forkPushWarning ? (
        <ComposerForkPushWarning warning={props.forkPushWarning} />
      ) : null}
      <ComposerSubmitNotice
        disabledReason={startsThread ? undefined : disabledReason}
        disabledReasonId={disabledReasonId}
        createError={
          startsThread || !createError
            ? null
            : { ...createError, help: createError.startPageHelp ?? createError.help }
        }
      />
    </div>
  )
}

function Hint({
  id,
  tone,
  status = false,
  action,
  busy = false,
  onAction,
  children
}: {
  id?: string
  tone?: 'error'
  status?: boolean
  action?: string
  busy?: boolean
  onAction?: (event: React.MouseEvent<HTMLButtonElement>) => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <p
      id={id}
      role={status ? 'status' : undefined}
      className={
        tone === 'error'
          ? 'wrap-anywhere whitespace-pre-line text-xs text-destructive'
          : 'wrap-anywhere text-xs text-muted-foreground'
      }
    >
      {children}
      {action ? (
        <>
          {' '}
          <Button
            type="button"
            variant="link-underlined"
            size="inlineText"
            disabled={busy}
            onClick={onAction}
          >
            {action}
          </Button>
        </>
      ) : null}
    </p>
  )
}
