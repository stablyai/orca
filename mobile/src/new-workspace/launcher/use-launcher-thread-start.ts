import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { structuredSessionOperationId } from '../../session/native-chat/agent-session/structured-session-operation-id'
import { translate } from '../../i18n/mobile-i18n'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { LauncherPlace } from './launcher-places'
import {
  releaseLauncherStartId,
  reserveLauncherStartId,
  stopAwaitingLauncherStart,
  type LauncherStartId
} from './launcher-start-id'
import {
  startLauncherThread,
  type LauncherThreadStart,
  type StartedThread
} from './start-launcher-thread'
import type { LauncherPhotos } from './launcher-bot-photos'
import { startLauncherBotChat, type LauncherBot } from './use-launcher-bots'
import type { SentPlace, WorkspaceSend } from '../sent/sent-workspaces'

const serverOf = (host: ExecutionHostId) => (host === LOCAL_EXECUTION_HOST_ID ? undefined : host)

/** Still uncertain the second time, the computer can't tell: the next start is a new one.
 *  A repeat that never went out says nothing about the first. */
const isStartIdSpent = (
  { again }: LauncherStartId,
  launchSent: boolean,
  result: LauncherThreadStart
): boolean => (again ? launchSent : result.kind === 'started' || !result.uncertain)

/** Starts what doesn't make a workspace: a thread in one that is there, or a chat with a bot. */
export function useLauncherThreadStart(args: {
  /** The project's own computer. */
  client: RpcClient | null
  desktopClient: RpcClient | null
  hostId: string | undefined
  repoServer: ExecutionHostId | undefined
  place: LauncherPlace | null
  placeName: string
  /** The project that workspace belongs to. */
  project: string
  hostLabelById: ReadonlyMap<ExecutionHostId, string> | undefined
  bot: LauncherBot | null
  agent: string
  prompt: string
  photos: LauncherPhotos
  sessionOptions?: Readonly<Record<string, string>>
  /** The project computer's settings, as it sent them. */
  hostSettings: unknown
  draftKey: string
  settleDraft: (promptSent: boolean) => Promise<string | undefined>
  setError: (error: string) => void
  onStarted: (thread: StartedThread, executionHost?: ExecutionHostId) => void
}) {
  const queryClient = useQueryClient()
  const [starting, setStarting] = useState(false)
  const inFlight = useRef(false)
  const retry = useRef<{ target: string; text: string; id: string } | null>(null)
  // Where a start with no answer yet went.
  const unanswered = useRef<SentPlace | null>(null)
  // Set once the launcher closed on a start with no answer yet: how it ends is told there.
  const left = useRef<WorkspaceSend | null>(null)
  const closed = useRef(false)
  useEffect(() => {
    closed.current = false
    return () => {
      closed.current = true
    }
  }, [])

  async function start(): Promise<void> {
    const { bot, client, desktopClient, hostId, place, prompt } = args
    if (inFlight.current) {
      return
    }
    inFlight.current = true
    const server = bot ? serverOf(bot.executionHost) : args.repoServer
    unanswered.current = {
      project: bot ? '' : args.project,
      executionHost: server,
      computer: server && args.hostLabelById?.get(server),
      thread: true,
      workspace: bot ? undefined : args.placeName
    }
    setStarting(true)
    try {
      const target =
        bot && prompt.trim() ? JSON.stringify([hostId, bot.key, args.photos.paths]) : null
      if (!target) {
        retry.current = null
      } else if (retry.current?.target !== target || retry.current.text !== prompt) {
        retry.current = { target, text: prompt, id: structuredSessionOperationId() }
      }
      const currentRetry = retry.current
      const agent = isTuiAgent(args.agent) ? args.agent : null
      const startId =
        !bot && place && client && agent && prompt.trim()
          ? await reserveLauncherStartId(
              args.draftKey,
              JSON.stringify([hostId, server, place.worktreeId, agent, args.sessionOptions]),
              prompt
            )
          : null
      let launchSent = false
      const result = bot
        ? desktopClient && hostId
          ? await startLauncherBotChat({
              queryClient,
              desktopClient,
              hostId,
              bot,
              text: prompt,
              newChatId: currentRetry?.id,
              onNewChatId: (id) => {
                if (currentRetry && retry.current === currentRetry) {
                  currentRetry.id = id
                }
              },
              photos: args.photos
            })
          : null
        : place && client
          ? await startLauncherThread({
              client,
              hostId,
              worktreeId: place.worktreeId,
              name: args.placeName,
              agent,
              prompt,
              sessionOptions: args.sessionOptions,
              hostSettings: args.hostSettings,
              mintOperationId: startId
                ? () => {
                    launchSent = true
                    return startId.id
                  }
                : undefined
            }).finally(() => startId && stopAwaitingLauncherStart(startId.id))
          : null
      unanswered.current = null
      if (!result) {
        return
      }
      const spentStartId =
        startId && isStartIdSpent(startId, launchSent, result) ? startId.id : undefined
      if (left.current) {
        await left.current.finish(
          result.kind === 'failed'
            ? { failed: result.message, uncertain: result.uncertain, spentStartId }
            : {
                created: result.thread,
                spentStartId,
                restore: prompt.trim() && !result.promptSent ? 'prompt' : undefined
              }
        )
        return
      }
      let startReleased = true
      if (spentStartId) {
        startReleased =
          (await releaseLauncherStartId(args.draftKey, spentStartId)) ||
          (await releaseLauncherStartId(args.draftKey, spentStartId))
      }
      if (result.kind === 'failed') {
        // Uncertain is not a failure to retry: sending again could start a second one.
        if (!result.uncertain) {
          triggerError()
        }
        args.setError(result.message)
        return
      }
      retry.current = null
      const draftWarning =
        !startReleased && result.promptSent
          ? translate(
              'newWorkspace.launcher.draftSaveFailed',
              'Couldn’t save draft changes. Check the workspace before sending again.'
            )
          : await args.settleDraft(result.promptSent)
      const thread = result.thread
      if (draftWarning) {
        thread.warning = [thread.warning, draftWarning].filter(Boolean).join(' ')
      }
      // Closed meanwhile: it runs on, and the user stays where they went.
      if (!closed.current) {
        triggerSuccess()
        args.onStarted(thread, bot ? serverOf(bot.executionHost) : args.repoServer)
      }
    } finally {
      inFlight.current = false
      unanswered.current = null
      setStarting(false)
    }
  }

  return {
    starting,
    start,
    /** Closes on a start that has no answer yet; false when there is nothing left to wait for. */
    leave: (
      send: (
        withPrompt: boolean,
        source: null,
        place: SentPlace,
        withNote: boolean
      ) => WorkspaceSend
    ): boolean => {
      // A second Back while the sheet slides away has nothing more to hand over.
      if (left.current) {
        return true
      }
      if (!unanswered.current) {
        return false
      }
      // The text goes along, so it can't be sent a second time.
      left.current = send(true, null, unanswered.current, false)
      // Unlike a new workspace's, its request goes out as good as at once.
      void left.current.ask()
      return true
    }
  }
}
