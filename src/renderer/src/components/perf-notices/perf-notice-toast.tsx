import { toast } from 'sonner'
import { ArrowRight, Lightbulb } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import { getEffectiveBrowserMemorySaverHours } from '../../../../shared/browser/guest-lifecycle/browser-memory-saver'
import { formatBytes } from '../../../../shared/text/format-bytes'
import { getDeleteTopoChatsSearchEntry } from '../settings/agents/behavior/delete-agent-history-search'
import { getSettingsTitleTargetId } from '../settings/section-layout/settings-target-highlight'
import type { OldTopoChatsPreview } from '../../../../shared/workspace-cleanup/old-topo-chats'
import {
  hasEnabledGeneralWorkspaceCleanupRule,
  normalizeWorkspaceCleanupRules
} from '../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { recordPerfNoticeShown, snoozePerfNotice } from './perf-notice-ledger'
import { setPerfNoticeOff } from './perf-notice-opt-out'

export type PerfNotice =
  | { id: 'hidden-browser-tabs'; count: number; hours: number }
  | { id: 'disk-almost-full'; freeBytes: number }
  | { id: 'topo-chat-history'; bytes: number }
  | ({ id: 'old-topo-chats' } & OldTopoChatsPreview)

type Copy = {
  title: string
  description: string
  action?: { label: React.ReactNode; onClick: (event: React.MouseEvent<HTMLButtonElement>) => void }
}

/** The hours Memory Saver will use once on, so the copy matches what the button does. */
export function memorySaverHours(): number {
  return getEffectiveBrowserMemorySaverHours(
    useAppStore.getState().settings?.browserMemorySaverHours
  )
}

function copyFor(notice: PerfNotice): Copy {
  switch (notice.id) {
    case 'hidden-browser-tabs':
      return {
        title: translate('perfNotices.hiddenTabs.title', 'Save memory from inactive tabs'),
        // Why: the count and hours are the trigger itself, so the notice says what it found.
        description:
          notice.hours === 1
            ? translate(
                'perfNotices.hiddenTabs.descriptionOneHour',
                "You have {{count}} tabs you haven't viewed in over an hour. Turn on Memory Saver to free up their memory.",
                {
                  count: notice.count,
                  defaultValue_one:
                    "You have {{count}} tab you haven't viewed in over an hour. Turn on Memory Saver to free up its memory."
                }
              )
            : translate(
                'perfNotices.hiddenTabs.description',
                "You have {{count}} tabs you haven't viewed in over {{hours}} hours. Turn on Memory Saver to free up their memory.",
                {
                  count: notice.count,
                  hours: notice.hours,
                  defaultValue_one:
                    "You have {{count}} tab you haven't viewed in over {{hours}} hours. Turn on Memory Saver to free up its memory."
                }
              ),
        action: {
          label: translate('perfNotices.hiddenTabs.turnOnMemorySaver', 'Turn on Memory Saver'),
          onClick: () =>
            void useAppStore
              .getState()
              .updateSettings({ browserGuestWorktreeRetentionBudget: true })
        }
      }
    case 'disk-almost-full': {
      const rules = normalizeWorkspaceCleanupRules(
        useAppStore.getState().settings?.workspaceCleanupPolicy
      )
      return {
        title: translate('perfNotices.disk.title', 'Your disk is almost full'),
        description: translate(
          'perfNotices.disk.descriptionWithFreeSpace',
          'Your disk has {{size}} left. Delete workspaces you no longer need to free up space.',
          { size: formatBytes(notice.freeBytes) }
        ),
        action: {
          label: hasEnabledGeneralWorkspaceCleanupRule(rules)
            ? translate('perfNotices.disk.reviewAutoCleanup', 'Review auto-cleanup')
            : translate('perfNotices.disk.turnOnAutoCleanup', 'Turn on auto-cleanup'),
          onClick: () => useAppStore.getState().openModal('workspace-cleanup-setup')
        }
      }
    }
    case 'topo-chat-history':
      return {
        title: translate('perfNotices.topoChatHistory.title', 'Free up space from old chats'),
        description: translate(
          'perfNotices.topoChatHistory.description',
          'Your saved chats use {{size}}. Delete chats from deleted workspaces to free space.',
          { size: formatBytes(notice.bytes) }
        ),
        action: {
          label: (
            <span className="inline-flex items-center gap-1.5">
              {translate('perfNotices.topoChatHistory.review', 'Review setting')}
              <ArrowRight className="size-3.5" aria-hidden />
            </span>
          ),
          onClick: () => {
            const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
            openSettingsTarget({
              pane: 'agents',
              repoId: null,
              hostScope: { kind: 'local' },
              sectionId: getSettingsTitleTargetId(getDeleteTopoChatsSearchEntry().title),
              focusFirstControl: true
            })
            openSettingsPage()
          }
        }
      }
    case 'old-topo-chats':
      return {
        title: translate(
          'perfNotices.oldTopoChats.deletedWorkspacesTitle',
          'You have about {{size}} of chats from deleted workspaces',
          { size: formatBytes(notice.bytes) }
        ),
        description: translate(
          'perfNotices.oldTopoChats.deletedWorkspacesDescription',
          'Free up space by removing them.'
        ),
        action: {
          label: translate('perfNotices.oldTopoChats.freeUpSpace', 'Free up space'),
          onClick: (event) => {
            event.preventDefault()
            useAppStore.getState().openModal('delete-old-topo-chats', {
              previewId: notice.previewId,
              chats: notice.chats,
              bytes: notice.bytes
            })
          }
        }
      }
  }
}

export function perfNoticeToastId(id: PerfNotice['id']): string {
  return `perf-notice-${id}`
}

export function showPerfNotice(notice: PerfNotice, now: number): void {
  const id = notice.id
  recordPerfNoticeShown(id, now)
  const copy = copyFor(notice)
  toast(copy.title, {
    id: perfNoticeToastId(id),
    description: copy.description,
    // Why: a lightbulb marks a suggestion, not an alert or an error.
    icon: <Lightbulb className="size-4 text-muted-foreground" />,
    duration: Infinity,
    classNames: TRAILING_ACTIONS_CLASS_NAMES,
    action: copy.action,
    cancel:
      id === 'old-topo-chats' || id === 'disk-almost-full'
        ? undefined
        : {
            label: translate('perfNotices.dontShowAgain', "Don't show again"),
            onClick: () => setPerfNoticeOff(id, true)
          },
    // Why: the close button is "not now": the notice stays quiet for its snooze window.
    onDismiss: () => snoozePerfNotice(id, Date.now())
  })
}
