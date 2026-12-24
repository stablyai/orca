import { onThreadTransferFinished } from '../../drafts/thread-editor-lease'
import { nativeChatComposerSelection } from '../focus/native-chat-composer-mount'
import { structuredAgentSessionDraftScopeKey } from '../../drafts/native-chat-draft-scope'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { readBotGroups, subscribeToBotGroupChanges } from '@/lib/bot-group-catalog-snapshot'
import { useRef, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import { Check, ChevronDown, Copy, Folder } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { ThreadDestinationList } from '@/components/sidebar/threads/ThreadDestinationPicker'
import { useThreadBotFilter } from '@/components/sidebar/threads/use-thread-bot-filter'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { unsentThread } from '@/lib/agent-session/unsent-thread'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { switchThreadWorkspace } from '../../drafts/switch-thread-workspace'
import type { Worktree } from '../../../../../../shared/worktree/types'

export type ThreadLocation = { sessionId: string; workspaceId: string }
// 只有本地桌面页脚能请求宿主资格，历史记录和空消息列表都不能授予资格。
export function useThreadLocation(sessionId: string | undefined, workspaceId: string | undefined) {
  const [location, setLocation] = useState<ThreadLocation>()
  useEffect(() => {
    setLocation(undefined)
    if (
      !sessionId ||
      !workspaceId ||
      isWebClientLocation() ||
      !window.api?.repos?.threadFolder ||
      !navigator.locks ||
      typeof indexedDB === 'undefined'
    ) {
      return
    }
    return watchLocation(sessionId, workspaceId, setLocation)
  }, [sessionId, workspaceId])
  return sessionId && location?.sessionId === sessionId && location.workspaceId === workspaceId
    ? location
    : undefined
}

// 监听目标页就绪和交接结束，销毁后丢弃过期的异步结果。
function watchLocation(
  sessionId: string,
  workspaceId: string,
  setLocation: (location: ThreadLocation | undefined) => void
) {
  let current = true
  let timer: ReturnType<typeof setTimeout> | undefined
  let delay = 50
  let sequence = 0
  // 仅等待有宿主来源的视图。T2 通知会立即重新核对，普通输入不轮询。
  const inspect = () => {
    const request = ++sequence
    clearTimeout(timer)
    void unsentThread({ action: 'inspect', sessionId })
      .then((result) => {
        if (!current || request !== sequence) {
          return
        }
        if (result.eligible && result.workspaceId === workspaceId) {
          setLocation({ sessionId, workspaceId })
        } else {
          setLocation(undefined)
          if (result.awaitingView && delay <= 6400) {
            timer = setTimeout(inspect, delay)
            delay *= 2
          }
        }
      })
      .catch(() => {})
  }
  const off = onThreadTransferFinished(sessionId, inspect)
  inspect()
  return () => {
    current = false
    clearTimeout(timer)
    off()
  }
}

// 文件夹选择和注册都在桌面侧完成，确认只针对探测到的那个真实目录。
async function otherFolder(
  known: Worktree[],
  confirm: (path: string) => Promise<boolean>,
  sessionId: string
) {
  const probe = window.api.repos.threadFolder
  if (!probe) {
    return
  }
  const profile = useAppStore.getState().activeOrcaProfileId
  const current = () =>
    useAppStore.getState().activeOrcaProfileId === profile &&
    selectFrontTab(useAppStore.getState())?.entityId === sessionId
  const path = await window.api.repos.pickFolder()
  if (!path || !current()) {
    return
  }
  const eligible = async () =>
    current() && (await unsentThread({ action: 'inspect', sessionId })).eligible && current()
  if (!(await eligible())) {
    return
  }
  const args = { path, sessionId }
  let result = await probe(args)
  if (!current()) {
    return
  }
  if (!result.workspaceId && !result.repoId) {
    if (
      !result.confirmation ||
      !(await eligible()) ||
      !(await confirm(result.realPath)) ||
      !(await eligible())
    ) {
      return
    }
    result = await probe({ ...args, confirmation: result.confirmation })
  }
  if (!current()) {
    return
  }
  if (result.workspaceId && known.some((item) => item.id === result.workspaceId)) {
    return result.workspaceId
  }
  if (!result.repoId) {
    if (result.workspaceId) {
      await appStoreActions.fetchFolderWorkspaces({
        runtimeEnvironmentId: null,
        throwOnError: true
      })
      if (current() && useAppStore.getState().getKnownWorktreeById(result.workspaceId, 'local')) {
        return result.workspaceId
      }
    }
    throw new Error('thread_folder_missing')
  }
  await appStoreActions.fetchRepos({ runtimeEnvironmentId: null, throwOnError: true })
  await appStoreActions.fetchWorktrees(result.repoId, { executionHostId: 'local' })
  const worktree = selectWorktreesByRepo(useAppStore.getState())[result.repoId]?.find(
    (item) =>
      (item.hostId ?? 'local') === 'local' &&
      !item.runtimeOwnerEnvironmentId &&
      item.id === result.workspaceId
  )
  if (
    !current() ||
    !worktree ||
    worktree.isArchived ||
    worktree.botOwner ||
    worktree.orchestrationProvenance ||
    worktree.isBare
  ) {
    throw new Error('thread_folder_missing')
  }
  return worktree.id
}

// 目录索引只在弹层打开期间订阅。
function LocalThreadList({
  label,
  choose
}: {
  label: string
  choose: (id?: string, known?: Worktree[]) => void
}) {
  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')
  const projectGroups = useAppStoreKey('projectGroups')
  const bots = useSyncExternalStore(subscribeToBotChanges, readBots, readBots)
  const groups = useSyncExternalStore(subscribeToBotGroupChanges, readBotGroups, readBotGroups)
  const isBot = useThreadBotFilter(bots, groups)
  return (
    <ThreadDestinationList
      label={label}
      store={{
        repos,
        repoMap: getIndexedRepoMap(repos),
        worktreesByRepo,
        folderWorkspaces,
        projectGroups
      }}
      isBot={isBot}
      select={(target) => choose(target?.id)}
      chooseFolder={(known) => choose(undefined, known)}
    />
  )
}
// 仅切换本条新对话，复制动作保持独立。
export function ThreadWorkspacePicker({
  location,
  checkout,
  path,
  copied,
  copy,
  textClassName
}: {
  location: ThreadLocation
  checkout: string
  path?: string | null
  copied: boolean
  copy: () => void
  textClassName: string
}) {
  const selection = useRef<{ from: number; to: number } | undefined>(undefined)
  const capture = () => {
    selection.current = nativeChatComposerSelection(
      structuredAgentSessionDraftScopeKey(location.sessionId),
      true
    )
  }
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const confirm = useContext(ConfirmationDialogContext)
  const t = useTranslate()
  const label = t('threads.switchLocation', 'Change thread folder')
  const copyLabel = t('threads.copyName', 'Copy folder name')
  const choose = async (id?: string, known?: Worktree[]) => {
    setOpen(false)
    if (busy) {
      return
    }
    setBusy(true)
    try {
      const target = known
        ? await otherFolder(
            known,
            async (folder) =>
              Boolean(
                confirm &&
                (await confirm({
                  title: t('threads.addFolder', 'Add this folder to Projects?'),
                  description: t(
                    'threads.folderDescription',
                    'Orca will add {{path}} to your projects and open this thread there.',
                    { path: folder }
                  ),
                  confirmLabel: t('threads.addAndSwitch', 'Add and switch'),
                  initialFocus: 'cancel'
                }))
              ),
            location.sessionId
          )
        : id
      if (target && target !== location.workspaceId) {
        await switchThreadWorkspace(location.sessionId, target, selection.current)
      }
    } catch {
      toast.error(t('threads.switchFailed', 'Could not switch folders. Your draft was kept.'))
    }
    setBusy(false)
  }
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="h-5.5 min-w-16 max-w-56 shrink justify-start"
            onPointerDown={capture}
            onKeyDown={capture}
            aria-label={label}
            title={path ?? checkout}
            disabled={busy}
          >
            <Folder className="size-3 shrink-0" aria-hidden />
            <span className={textClassName}>{checkout}</span>
            <ChevronDown className="size-3 shrink-0" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          collisionPadding={8}
          className="w-80 max-w-[calc(100vw-1rem)]"
        >
          <LocalThreadList label={label} choose={(id, known) => void choose(id, known)} />
        </PopoverContent>
      </Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="shrink-0"
            aria-label={copyLabel}
            onClick={copy}
          >
            {copied ? (
              <Check className="size-3 text-status-success" aria-hidden />
            ) : (
              <Copy className="size-3" aria-hidden />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">{copyLabel}</TooltipContent>
      </Tooltip>
    </>
  )
}
