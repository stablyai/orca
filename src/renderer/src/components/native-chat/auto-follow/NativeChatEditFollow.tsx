import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isOrcaWindowForegroundFocused } from '@/attention/orca-window-foreground-focus'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { relativePathInsideRoot } from '../../../../../shared/file-access/cross-platform-path'
import {
  finalizeEditFile,
  type NativeChatEditFile
} from '../../../../../shared/native-chat/tools/native-chat-edit-model'
import { editLinesFromUnifiedPatch } from '../../../../../shared/native-chat/tools/native-chat-unified-patch'
import { createEditFollowAdmission } from './edit-follow-admission'
import type { useNativeChatHostOutage } from '../host-access/use-native-chat-host-outage'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import type { useNativeChatStructuredSessionController } from '../use-native-chat-structured-session-controller'

const DiffBody = lazy(() => import('../tools/diffs/NativeChatDiffCardBody'))
const enabledWorktrees = new Set<string>()

type EditFollowProps = {
  worktreeId: string
  tabId: string
  groupId: string
  items: readonly AgentJournalRenderItem[]
}

export function NativeChatEditFollow({
  activeProps: pane,
  ownerWorktreeId,
  hostOutage,
  controller
}: {
  activeProps: Omit<NativeChatStructuredViewProps, 'mode'>
  ownerWorktreeId: string | null
  hostOutage: ReturnType<typeof useNativeChatHostOutage>
  controller: Pick<
    ReturnType<typeof useNativeChatStructuredSessionController>['controller'],
    'epoch' | 'fence' | 'liveJournalItems'
  >
}) {
  const { groupId, tabId, sessionId } = pane
  if (
    !pane.isVisible ||
    !pane.isFocusedGroup ||
    pane.target.kind !== 'local' ||
    pane.agent !== 'codex' ||
    isWebClientLocation() ||
    !ownerWorktreeId ||
    !groupId ||
    hostOutage
  ) {
    return null
  }
  return (
    <LocalEditFollow
      sessionKey={JSON.stringify([tabId, sessionId, controller.epoch, controller.fence])}
      worktreeId={ownerWorktreeId}
      tabId={tabId}
      groupId={groupId}
      items={controller.liveJournalItems}
    />
  )
}

function LocalEditFollow({ sessionKey, ...props }: EditFollowProps & { sessionKey: string }) {
  const worktree = useActiveWorktree()
  if (
    !worktree ||
    worktree.id !== props.worktreeId ||
    (worktree.hostId ?? 'local') !== 'local' ||
    worktree.runtimeOwnerEnvironmentId ||
    /^[\\/]{2}/.test(worktree.path)
  ) {
    return null
  }
  const worktreeKey = worktree.identity?.key ?? worktree.id
  return (
    <EditFollowPreview
      key={JSON.stringify([worktreeKey, worktree.path, sessionKey])}
      worktreeKey={worktreeKey}
      rootPath={worktree.path}
      {...props}
    />
  )
}

function EditFollowPreview({
  worktreeKey,
  worktreeId,
  rootPath,
  tabId,
  groupId,
  items
}: EditFollowProps & { worktreeKey: string; rootPath: string }): React.JSX.Element {
  const t = useTranslate()
  const [mode, setMode] = useState<'off' | 'following' | 'paused'>(() =>
    enabledWorktrees.has(worktreeKey) ? 'paused' : 'off'
  )
  const [preview, setPreview] = useState<NativeChatEditFile | null>(null)
  const [admission] = useState(createEditFollowAdmission)
  const controls = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (mode !== 'following') {
      return
    }
    function pause() {
      admission.pause()
      setMode('paused')
    }
    function onNavigate(event: Event) {
      const target = event.target
      if (
        target instanceof Element &&
        (controls.current?.contains(target) || target.closest('[data-native-chat-composer-scope]'))
      ) {
        return
      }
      pause()
    }
    function onVisibilityChange() {
      if (!isOrcaWindowForegroundFocused()) {
        pause()
      }
    }
    const unsubscribe = useAppStore.subscribe((state) => {
      if (
        state.activeView !== 'terminal' ||
        state.activeWorktreeId !== worktreeId ||
        (state.activeWorkspaceExecutionHostId ?? 'local') !== 'local' ||
        state.activeGroupIdByWorktree[worktreeId] !== groupId ||
        state.groupsByWorktree[worktreeId]?.find((group) => group.id === groupId)?.activeTabId !==
          tabId
      ) {
        pause()
      }
    })
    window.addEventListener('pointerdown', onNavigate, true)
    window.addEventListener('focusin', onNavigate, true)
    window.addEventListener('wheel', pause, { capture: true, passive: true })
    window.addEventListener('touchmove', pause, { capture: true, passive: true })
    window.addEventListener('blur', pause)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      admission.pause()
      unsubscribe()
      window.removeEventListener('pointerdown', onNavigate, true)
      window.removeEventListener('focusin', onNavigate, true)
      window.removeEventListener('wheel', pause, true)
      window.removeEventListener('touchmove', pause, true)
      window.removeEventListener('blur', pause)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [admission, groupId, mode, tabId, worktreeId])

  useLayoutEffect(() => {
    if (mode !== 'following' || !isOrcaWindowForegroundFocused()) {
      return
    }
    const row = items.findLast(
      (item): item is AgentJournalRenderItem & { editCompletedAt: number } =>
        item.body.kind === 'diff' &&
        'editCompletedAt' in item &&
        typeof item.editCompletedAt === 'number'
    )
    const body = row?.body
    if (!row || row.recovered || row.shortened || body?.kind !== 'diff' || body.patch.truncated) {
      return
    }
    const current = admission.admit(row.editCompletedAt, row.sequence)
    if (!current) {
      return
    }
    void window.api.fs
      .pathExists({ filePath: body.path, withinWorktree: rootPath })
      .then((exists) => {
        if (!exists || !current() || !isOrcaWindowForegroundFocused()) {
          return
        }
        const patch = editLinesFromUnifiedPatch(body.patch.head, { implicitFirstHunk: true })
        if (patch) {
          const file = finalizeEditFile({
            path: body.path,
            oldPath: null,
            changeKind: 'edited',
            ...patch
          })
          if (file.added || file.removed) {
            setPreview(file)
          }
        }
      })
      .catch(() => {})
  }, [admission, items, mode, rootPath])

  const toggleLabel = t('components.native-chat.editFollow.toggle', 'Follow edits')
  return (
    <section aria-label={toggleLabel} className="min-h-0 shrink-0 border-b border-border bg-card">
      <div ref={controls} className="flex min-w-0 items-center gap-2 px-2 py-1">
        <Button
          size="xs"
          variant="chat-tool"
          aria-pressed={mode !== 'off'}
          onClick={() => {
            if (mode !== 'off') {
              enabledWorktrees.delete(worktreeKey)
              admission.pause()
              setPreview(null)
              setMode('off')
            } else {
              enabledWorktrees.add(worktreeKey)
              admission.arm(Date.now())
              setMode('following')
            }
          }}
        >
          {toggleLabel}
        </Button>
        {mode === 'paused' && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              admission.arm(Date.now())
              setMode('following')
            }}
          >
            {t('components.native-chat.editFollow.resume', 'Resume following')}
          </Button>
        )}
        {preview && (
          <span
            className="min-w-0 truncate font-mono text-xs text-muted-foreground"
            title={preview.path}
          >
            {relativePathInsideRoot(rootPath, preview.path) ?? preview.path}
          </span>
        )}
      </div>
      {preview && (
        <div className="max-h-[30cqh] overflow-auto px-2 pb-2 scrollbar-sleek">
          <Suspense fallback={null}>
            <DiffBody file={preview} />
          </Suspense>
        </div>
      )}
    </section>
  )
}
