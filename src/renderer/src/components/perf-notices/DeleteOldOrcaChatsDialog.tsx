import { ArrowRight, Clock } from 'lucide-react'
import { Trans } from 'react-i18next'
import { toast } from 'sonner'
import { i18n, translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { Button } from '@/components/ui/button'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { formatBytes } from '../../../../shared/text/format-bytes'
import { joinSentences } from '../../../../shared/text/sentence-joining'
import {
  DELETE_OLD_ORCA_CHATS_REPLY_MS,
  type OldOrcaChatsDeletion
} from '../../../../shared/workspace-cleanup/old-orca-chats'
import { getDeleteOrcaChatsSearchEntry } from '../settings/agents/behavior/delete-agent-history-search'
import { getSettingsTitleTargetId } from '../settings/section-layout/settings-target-highlight'
import { perfNoticeToastId } from './perf-notice-toast'
import { appStoreActions } from '@/store/actions'

function openCleanupSetting(): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({
    pane: 'agents',
    repoId: null,
    hostScope: { kind: 'local' },
    sectionId: getSettingsTitleTargetId(getDeleteOrcaChatsSearchEntry().title),
    focusFirstControl: true
  })
  openSettingsPage()
}

export async function requestOldOrcaChatDeletion(previewId: string): Promise<OldOrcaChatsDeletion> {
  const timeoutMs = DELETE_OLD_ORCA_CHATS_REPLY_MS
  return withTimeout(
    callRuntimeRpc<OldOrcaChatsDeletion>(
      runtimeTargetForOwnerEnvironment(null),
      'workspaceCleanup.deleteOldOrcaChats',
      { previewId, replyBy: Date.now() + timeoutMs },
      { timeoutMs }
    ),
    timeoutMs,
    { status: 'reply-unknown' }
  )
}

async function deleteOldChats(previewId: string): Promise<void> {
  const options = {
    id: perfNoticeToastId('orca-chat-history'),
    duration: Infinity,
    closeButton: true,
    dismissible: true,
    classNames: TRAILING_ACTIONS_CLASS_NAMES
  }
  toast.loading(translate('perfNotices.orcaChatHistory.deleting', 'Deleting old chats…'), {
    ...options,
    description: undefined,
    action: undefined,
    icon: undefined,
    closeButton: false,
    dismissible: false
  })
  const result = await requestOldOrcaChatDeletion(previewId)
  const changeSetting = {
    ...options,
    classNames: {
      ...TRAILING_ACTIONS_CLASS_NAMES,
      actionButton: '!bg-secondary !text-secondary-foreground hover:!bg-secondary/80'
    },
    action: {
      label: translate('perfNotices.orcaChatHistory.changeSetting', 'Change setting'),
      onClick: openCleanupSetting
    }
  }
  const unconfirmed = result.status === 'reply-unknown'
  if (
    unconfirmed ||
    result.status === 'expired' ||
    result.status === 'failed' ||
    result.status === 'setting-unknown'
  ) {
    toast.error(
      unconfirmed
        ? translate(
            'perfNotices.orcaChatHistory.replyUnknown',
            "Couldn't confirm whether old chats were deleted"
          )
        : translate('perfNotices.orcaChatHistory.deleteFailed', "Couldn't delete old chats"),
      {
        ...options,
        description: unconfirmed
          ? undefined
          : result.status === 'setting-unknown'
            ? translate('perfNotices.orcaChatHistory.settingUnknown', 'Nothing was deleted.')
            : translate(
                'perfNotices.orcaChatHistory.nothingChanged',
                "Nothing was deleted and the setting wasn't changed."
              ),
        action: {
          label: (
            <span className="inline-flex items-center gap-1.5">
              {translate('perfNotices.orcaChatHistory.review', 'Review setting')}
              <ArrowRight className="size-3.5" aria-hidden />
            </span>
          ),
          onClick: openCleanupSetting
        }
      }
    )
    return
  }
  const automatic = translate(
    'perfNotices.orcaChatHistory.automatic',
    'Chats from deleted workspaces will now be cleaned up automatically.'
  )
  if (result.status === 'still-deleting') {
    toast.info(translate('perfNotices.orcaChatHistory.stillDeleting', 'Still deleting old chats'), {
      ...changeSetting,
      icon: <Clock className="size-4" />,
      description: joinSentences([
        translate(
          'perfNotices.orcaChatHistory.takingLonger',
          'This is taking longer than expected and continues in the background.'
        ),
        automatic
      ])
    })
    return
  }
  const noneDeleted = translate(
    'perfNotices.orcaChatHistory.noneDeleted',
    'No old chats were deleted'
  )
  if (result.status === 'not-checked') {
    toast.info(noneDeleted, {
      ...changeSetting,
      description: joinSentences([
        translate(
          'perfNotices.orcaChatHistory.notChecked',
          "Some of your workspace folders couldn't be checked right now, so nothing was deleted yet."
        ),
        automatic
      ])
    })
    return
  }
  if (result.status === 'done') {
    const left =
      result.left > 0 &&
      translate(
        'perfNotices.orcaChatHistory.left',
        "{{count, number}} chats weren't deleted this time.",
        {
          count: result.left,
          defaultValue_one: "{{count, number}} chat wasn't deleted this time."
        }
      )
    const reclaimed =
      result.bytes > 0 &&
      translate(
        'perfNotices.orcaChatHistory.reclaimed',
        'About {{size}} will be freed in the background.',
        {
          size: formatBytes(result.bytes)
        }
      )
    const description = joinSentences([reclaimed || '', left || '', automatic])
    if (result.deleted === 0) {
      toast.info(noneDeleted, { ...changeSetting, description })
    } else {
      toast.success(
        translate('perfNotices.orcaChatHistory.deleted', 'Deleted {{count, number}} old chats', {
          count: result.deleted,
          defaultValue_one: 'Deleted {{count, number}} old chat'
        }),
        { ...changeSetting, description }
      )
    }
  }
}

export default function DeleteOldOrcaChatsDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const { previewId, chats, bytes } = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  if (typeof previewId !== 'string' || typeof chats !== 'number' || typeof bytes !== 'number') {
    return null
  }
  return (
    <Dialog open onOpenChange={(open) => !open && closeModal()}>
      <DialogContent surface="security" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {t('perfNotices.orcaChatHistory.confirmTitle', 'Free up {{size}}?', {
              size: formatBytes(bytes)
            })}
          </DialogTitle>
          <DialogDescription>
            <Trans
              i18n={i18n}
              defaults={t(
                'perfNotices.orcaChatHistory.confirmDescription',
                "Deletes {{count, number}} chats from workspaces you've already deleted. Orca will also delete them automatically from now on (you can turn it off in <settingsLink>Settings > Agents</settingsLink>). Chats in your current workspaces stay.",
                {
                  count: chats,
                  defaultValue_one:
                    "Deletes {{count, number}} chat from workspaces you've already deleted. Orca will also delete them automatically from now on (you can turn it off in <settingsLink>Settings > Agents</settingsLink>). Chats in your current workspaces stay."
                }
              )}
              components={{
                settingsLink: (
                  <button
                    type="button"
                    className="underline underline-offset-2 text-foreground hover:text-foreground/80 cursor-pointer"
                    onClick={() => {
                      closeModal()
                      openCleanupSetting()
                    }}
                  />
                )
              }}
            />
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={closeModal}>
            {t('components.settings.agents.deleteHistoryWithWorkspace.cancel', 'Cancel')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              closeModal()
              void deleteOldChats(previewId)
            }}
          >
            {t('perfNotices.orcaChatHistory.freeUpSpace', 'Free up space')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
