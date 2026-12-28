// What a room offers beyond its message box: search, scheduled messages, its canvas, each post's
// menu, and landing on the post a link or search names.
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { Keyboard } from 'react-native'
import { CalendarClock, FileText, Search } from 'lucide-react-native'
import type { BotGroup } from '../../../src/shared/bots/groups/bot-group'
import type { BotGroupPostLink } from '../../../src/shared/bots/groups/bot-group-post-link'
import { getRuntimePathBasename } from '../../../src/shared/file-access/cross-platform-path'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { navigateToMobileFilePreview } from '../files/preview/mobile-file-preview-navigation'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteHandoff } from '../navigation/route-handoff'
import { workspaceRouteParams } from '../navigation/workspace-execution-host'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botFailureMessage } from './core/bot-failure-message'
import { groupCanvas } from './bot-group-operations'
import { botGroupRouteHref, type BotGroupRoomPlace } from './bot-group-room-host'
import { MobileBotGroupPostSheet } from './MobileBotGroupPostSheet'
import { MobileBotGroupScheduleSheets } from './MobileBotGroupScheduleSheets'
import { MobileBotGroupSearchSheet } from './MobileBotGroupSearchSheet'
import type { MobileBotGroupThreadsState } from './use-closed-bot-group-threads'
import { useMobileBotGroupMarks, type MobileBotGroupMarks } from './use-mobile-bot-group-marks'
import type { useMobileBotGroupTranscript } from './use-mobile-bot-group-transcript'
import type { MobileBotGroupPostTarget } from './use-mobile-bot-group-post-landing'

export type MobileBotGroupRoomTools = {
  marks: MobileBotGroupMarks
  /** Menu rows; none on a computer whose Orca is older than these. */
  actions: ActionSheetAction[]
  sheets: ReactNode
  target: MobileBotGroupPostTarget | null
  onTargetSettled: (found: boolean) => void
  openPost: (link: BotGroupPostLink) => void
  /** Holding Send picks a time for the draft instead; absent where the computer can't. */
  holdSend: (draft: RoomDraft, hasPhotos: boolean) => (() => void) | undefined
}

type RoomDraft = { text: string; clearForSend: (sent: string) => void }

export function useMobileBotGroupRoomTools({
  client,
  place,
  group,
  threads,
  onPageRead,
  connected,
  initialPostId,
  onError
}: {
  client: RpcClient
  place: BotGroupRoomPlace
  group: BotGroup | undefined
  threads: Pick<MobileBotGroupThreadsState, 'threadId' | 'openRoom'>
  onPageRead: ReturnType<typeof useMobileBotGroupTranscript>['onPageRead']
  connected: boolean
  initialPostId: string | undefined
  onError: (message: string) => void
}): MobileBotGroupRoomTools {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const { groupId, pairedHostId, executionHost } = place
  const { threadId, openRoom } = threads
  const { marks, supported, edit, post, closePost } = useMobileBotGroupMarks(
    client,
    groupId,
    threadId,
    onPageRead,
    openRoom,
    onError
  )
  const [open, setOpen] = useState<'search' | 'schedule' | null>(null)
  const [later, setLater] = useState<{ opening: number; draft: RoomDraft | null }>({
    opening: 0,
    draft: null
  })
  const openSchedule = useCallback((draft: RoomDraft | null) => {
    setLater(({ opening }) => ({ opening: opening + 1, draft }))
    setOpen('schedule')
  }, [])
  const [target, setTarget] = useState<MobileBotGroupPostTarget | null>(
    initialPostId ? { postId: initialPostId } : null
  )
  const openPost = useCallback(
    (link: BotGroupPostLink) => {
      if (link.groupId !== groupId) {
        router.push(
          botGroupRouteHref(pairedHostId, link.groupId, executionHost, link.threadId, link.postId)
        )
        return
      }
      openRoom(link.threadId)
      setTarget(link.postId ? { postId: link.postId } : null)
    },
    [groupId, pairedHostId, executionHost, openRoom, router]
  )
  const openCanvas = async () => {
    if (!group) {
      return
    }
    try {
      const { path } = groupCanvas.interpret(
        await groupCanvas.request(client, {
          groupId,
          ...(threadId ? { threadId } : {}),
          create: true
        })
      )
      const name = getRuntimePathBasename(path)
      navigateToMobileFilePreview(router, {
        hostId: pairedHostId,
        ...workspaceRouteParams(executionHost),
        worktreeId: folderWorkspaceKey(group.folderWorkspaceId),
        relativePath: name,
        name,
        worktreeName: group.name
      })
    } catch (error) {
      onError(botFailureMessage(error) ?? String(error))
    }
  }
  const onTargetSettled = (found: boolean) => {
    setTarget(null)
    if (!found) {
      onError(t('bots.groups.post.gone', 'That message isn’t in this chat.'))
    }
  }
  const usable = supported && group !== undefined
  return {
    marks,
    target,
    onTargetSettled,
    openPost,
    holdSend: (draft, hasPhotos) =>
      usable
        ? () => {
            if (hasPhotos) {
              onError(
                t(
                  'bots.groups.schedule.textOnlyPhone',
                  'Only text can be sent later. Remove the photos first.'
                )
              )
              return
            }
            Keyboard.dismiss()
            openSchedule(draft)
          }
        : undefined,
    actions: useMemo(() => {
      const tool = (label: string, icon: typeof Search, onPress: () => void) => ({
        label,
        icon,
        onPress,
        disabled: !connected,
        closeBeforePress: true
      })
      return usable
        ? [
            tool(t('bots.groups.search.open', 'Search this group'), Search, () =>
              setOpen('search')
            ),
            tool(t('bots.groups.schedule.open', 'Scheduled messages'), CalendarClock, () =>
              openSchedule(null)
            ),
            tool(t('bots.groups.canvas.open', 'Open canvas'), FileText, () => void openCanvas())
          ]
        : []
    }, [usable, connected, t, openCanvas, openSchedule]),
    sheets: usable ? (
      <>
        <MobileBotGroupPostSheet
          post={post}
          groupId={groupId}
          threadId={threadId}
          marks={marks}
          edit={edit}
          onClose={closePost}
        />
        <MobileBotGroupSearchSheet
          visible={open === 'search'}
          client={client}
          groupId={groupId}
          onOpen={(hit) => {
            setOpen(null)
            openPost({ groupId, threadId: hit.threadId, postId: hit.postId })
          }}
          onClose={() => setOpen(null)}
        />
        <MobileBotGroupScheduleSheets
          key={later.opening}
          draft={later.draft}
          visible={open === 'schedule'}
          client={client}
          group={group}
          threadId={threadId}
          onClose={() => setOpen(null)}
        />
      </>
    ) : null
  }
}
