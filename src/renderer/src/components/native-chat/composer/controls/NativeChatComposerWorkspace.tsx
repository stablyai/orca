import { useMemo } from 'react'
import { Check, FilePenLine, Folder, GitBranch, GitCommitHorizontal, Server } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import { toast } from 'sonner'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { useAppStore } from '@/store'
import { useAppStoreEntry, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { useWorktreeGitCopyHostId } from '@/lib/workspace/ownership/worktree-git-copy'
import { useRepoSshGate } from '@/lib/workspace/catalog/use-repo-ssh-gate'
import { getRepoSshConnection } from '@/lib/workspace/catalog/repo-ssh-connection'
import { isMacAppDataPath } from '@/app-shell/platform/passive-macos-app-data-access'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { usePublishedMachineName } from '@/components/machine-identity/use-published-machine-name'
import {
  useRuntimeHostConfirmedConnected,
  useRuntimeHostStatusSelector
} from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { getUncommittedChangesLabel } from '@/components/workspace-cleanup/candidate-list/workspace-cleanup-candidate-labels'
import { getWorktreeGitIdentityDisplay } from '../../../../../../shared/worktree/row-display/git-identity-display'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  createNativeChatComposerWorkspaceSelector,
  type NativeChatComposerWorkspaceTarget
} from './native-chat-composer-workspace'
import { NativeChatComposerBranchPicker } from './NativeChatComposerBranchPicker'
import { NativeChatSlackMirrorItem } from '../../slack-mirror/NativeChatSlackMirrorItem'
import { NativeChatAntigravityAuthChip } from '../../antigravity-auth/NativeChatAntigravityAuthChip'

// Trim to cap height so flex centering aligns glyphs with icons; clip x only to keep descenders.
const FOOTER_TEXT =
  'min-w-0 overflow-x-clip text-ellipsis text-2xs whitespace-nowrap [text-box:trim-both_cap_alphabetic]'

export function NativeChatComposerWorkspace({
  terminalTabId,
  structuredTransport,
  pendingCreationId,
  isWorking = false
}: {
  terminalTabId: string
  pendingCreationId?: string
  structuredTransport?: NativeChatComposerWorkspaceTarget
  isWorking?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { worktreeId, runtimeEnvironmentId } = structuredTransport ?? {}
  const creationId = pendingCreationId ?? structuredTransport?.pendingCreationId
  const hasTransport = structuredTransport !== undefined
  const selector = useMemo(
    () =>
      createNativeChatComposerWorkspaceSelector(
        terminalTabId,
        hasTransport
          ? { worktreeId, runtimeEnvironmentId: runtimeEnvironmentId ?? null }
          : undefined,
        creationId
      ),
    [terminalTabId, worktreeId, runtimeEnvironmentId, hasTransport, creationId]
  )
  const {
    worktreeId: rowWorktreeId,
    repoId,
    hostId,
    kind,
    machine,
    checkout,
    path,
    branch,
    head
  } = useAppStore(useShallow(selector))
  const parsedHost = hostId ? parseExecutionHostId(hostId) : null
  const probedMachineName = useRuntimeHostStatusSelector(
    parsedHost?.kind === 'runtime' ? parsedHost.environmentId : null,
    (entry) => entry?.status?.machineName?.trim() || null
  )
  const displayedMachine =
    parsedHost?.kind === 'runtime' && machine === parsedHost.environmentId
      ? (probedMachineName ?? machine)
      : machine

  const identity = getWorktreeGitIdentityDisplay({ branch, head })
  const label =
    identity?.kind === 'branch'
      ? identity.branchName
      : identity
        ? t(
            'components.native-chat.composerWorkspace.detachedCommit',
            'Commit {{head}} (not a branch)',
            {
              head: identity.shortHead
            }
          )
        : undefined
  const identityCopyValue = identity?.kind === 'branch' ? identity.branchName : head
  const onCopyError = () => {
    toast.error(t('components.native-chat.composerWorkspace.copyFailed', 'Failed to copy'))
  }
  const identityCopy = useClipboardTextCopyFeedback(identityCopyValue ?? '', { onCopyError })
  const checkoutCopyValue = path
    ? formatClipboardFilePath(path, hostId ?? 'unresolved')
    : (checkout ?? '')
  const checkoutCopy = useClipboardTextCopyFeedback(checkoutCopyValue, { onCopyError })
  const copiedLabel = t('components.native-chat.copyMessage.copied', 'Copied')
  const copyIdentityButton =
    identity && label ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-5.5 min-w-0 max-w-full shrink justify-start"
            aria-label={t(
              'components.native-chat.composerWorkspace.copyIdentity',
              'Copy {{value0}}',
              { value0: label }
            )}
            onClick={() => void identityCopy.copyText()}
          >
            {identityCopy.status === 'copied' ? (
              <Check className="size-3 text-status-success" aria-hidden />
            ) : identity.kind === 'branch' ? (
              <GitBranch className="size-3" aria-hidden />
            ) : (
              <GitCommitHorizontal className="size-3" aria-hidden />
            )}
            <span className={`${FOOTER_TEXT} font-mono`}>{label}</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {identity.kind === 'detached' ? identity.tooltip : label}
        </TooltipContent>
      </Tooltip>
    ) : null

  return (
    <div className="@container mt-1 flex h-5.5 shrink-0 min-w-0 items-center gap-1.5 px-3 text-2xs text-chat-foreground-faint">
      {hostId && (
        <span
          className={
            identity
              ? 'hidden min-w-0 max-w-40 shrink items-center gap-1 @lg:flex'
              : 'hidden min-w-0 max-w-40 shrink items-center gap-1 @sm:flex'
          }
        >
          <Server className="size-3 shrink-0" aria-hidden />
          {hostId === 'local' ? (
            <LocalMachineName name={displayedMachine ?? ''} />
          ) : (
            <span className={FOOTER_TEXT} title={displayedMachine}>
              {displayedMachine}
            </span>
          )}
        </span>
      )}
      {checkout && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className={
                identity
                  ? 'hidden h-5.5 min-w-0 max-w-56 shrink justify-start @sm:flex'
                  : 'h-5.5 min-w-0 max-w-56 shrink justify-start'
              }
              aria-label={t(
                'components.native-chat.composerWorkspace.copyIdentity',
                'Copy {{value0}}',
                { value0: checkoutCopyValue }
              )}
              onClick={() => void checkoutCopy.copyText()}
            >
              {checkoutCopy.status === 'copied' ? (
                <Check className="size-3 text-status-success" aria-hidden />
              ) : (
                <Folder className="size-3" aria-hidden />
              )}
              <span className={FOOTER_TEXT}>{checkout}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {path}
          </TooltipContent>
        </Tooltip>
      )}
      <span role="status" className="sr-only">
        {checkoutCopy.status === 'copied' && copiedLabel}
      </span>
      <span role="status" className="sr-only">
        {identityCopy.status === 'copied' && copiedLabel}
      </span>
      <NativeChatSlackMirrorItem />
      {identity && (
        <div className="flex min-w-[min(100%,calc(var(--spacing)*18))] flex-1 items-center">
          {identity.kind === 'branch' &&
          rowWorktreeId &&
          repoId &&
          hostId &&
          path &&
          // Direct SSH ids aren't served by the git switch route; those keep click-to-copy.
          parseExecutionHostId(hostId)?.kind !== 'ssh' ? (
            <NativeChatComposerBranchPicker
              worktreeId={rowWorktreeId}
              worktreePath={path}
              hostId={hostId}
              repoId={repoId}
              branch={identity.branchName}
              turnActive={isWorking}
              textClassName={FOOTER_TEXT}
              fallback={copyIdentityButton}
            />
          ) : (
            copyIdentityButton
          )}
          {!creationId && identity?.kind === 'branch' && kind !== 'folder' && (
            <UncommittedChangesHint
              worktreeId={rowWorktreeId}
              host={parsedHost}
              path={path}
              head={head}
            />
          )}
        </div>
      )}
      <span className="ml-auto flex min-w-0 shrink items-center empty:hidden">
        <NativeChatAntigravityAuthChip textClassName={FOOTER_TEXT} />
      </span>
    </div>
  )
}

type WorkspaceGitCopy = {
  worktreeId: string | undefined
  host: ReturnType<typeof parseExecutionHostId>
  path: string | undefined
  head: string | undefined
}

function UncommittedChangesHint(copy: WorkspaceGitCopy): React.JSX.Element | null {
  const t = useTranslate()
  if (!useWorkspaceHasUncommittedChanges(copy)) {
    return null
  }
  const label = getUncommittedChangesLabel(t)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={label} className="shrink-0 px-0.5">
          <FilePenLine className="size-3 text-[color:var(--git-decoration-modified)]" aria-hidden />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function useWorkspaceHasUncommittedChanges({
  worktreeId,
  host,
  path,
  head
}: WorkspaceGitCopy): boolean {
  const live = useAppStateViewActive()
  const activeId = useAppStoreFieldsWhen(
    live && !!worktreeId && !!host && !!path && !!head && !isMacAppDataPath(path),
    ['workspaceSessionReady', 'activeWorktreeId'],
    (state) =>
      state.workspaceSessionReady && state.activeWorktreeId === worktreeId
        ? state.activeWorktreeId
        : null,
    null
  )
  const activeHostId = useWorktreeGitCopyHostId(activeId)
  const repo = useRepoById(activeId ? getRepoIdFromWorktreeId(activeId) : null)
  const sshConnection = repo ? getRepoSshConnection(repo) : null
  const ssh = useRepoSshGate(repo ?? {})
  const environmentId = host?.kind === 'runtime' ? host.environmentId : sshConnection?.environmentId
  const runtimeConnected = useRuntimeHostConfirmedConnected(environmentId ?? null)
  const slot =
    host?.id === activeHostId &&
    repo &&
    (!environmentId || runtimeConnected) &&
    (!ssh.connectionId || ssh.status === 'connected')
      ? activeId
      : null
  const owner = useAppStoreEntry('gitStatusHostByWorktree', slot)
  const statusHead = useAppStoreEntry('gitStatusHeadByWorktree', slot)
  const readError = useAppStoreEntry('gitStatusReadErrorByWorktree', slot)
  const huge = useAppStoreEntry('gitStatusHugeByWorktree', slot)
  const dirty = useAppStoreEntry('gitStatusByWorktree', slot, (entries) => !!entries?.length)
  return (
    !!slot && owner === host?.id && statusHead === head && readError === undefined && !huge && dirty
  )
}

function LocalMachineName({ name }: { name: string }): React.JSX.Element {
  const published = usePublishedMachineName(name)
  return (
    <span className={FOOTER_TEXT} title={published ?? undefined}>
      {published}
    </span>
  )
}
