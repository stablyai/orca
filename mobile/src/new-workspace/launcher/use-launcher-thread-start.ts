import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isTuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent-config'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { structuredSessionOperationId } from '../../session/native-chat/agent-session/structured-session-operation-id'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { LauncherPlace } from './launcher-places'
import { startLauncherThread, type StartedThread } from './start-launcher-thread'
import type { LauncherPhotos } from './launcher-bot-photos'
import { startLauncherBotChat, type LauncherBot } from './use-launcher-bots'

const serverOf = (host: ExecutionHostId) => (host === LOCAL_EXECUTION_HOST_ID ? undefined : host)

/** Starts what doesn't make a workspace: a thread in one that is there, or a chat with a bot. */
export function useLauncherThreadStart(args: {
  /** The project's own computer. */
  client: RpcClient | null
  desktopClient: RpcClient | null
  hostId: string | undefined
  repoServer: ExecutionHostId | undefined
  place: LauncherPlace | null
  placeName: string
  bot: LauncherBot | null
  agent: string
  prompt: string
  photos: LauncherPhotos
  sessionOptions?: Readonly<Record<string, string>>
  /** The project computer's settings, as it sent them. */
  hostSettings: unknown
  settleDraft: (promptSent: boolean) => Promise<string | undefined>
  setError: (error: string) => void
  onStarted: (thread: StartedThread, executionHost?: ExecutionHostId) => void
}) {
  const queryClient = useQueryClient()
  const [starting, setStarting] = useState(false)
  const inFlight = useRef(false)
  const retry = useRef<{ target: string; text: string; id: string } | null>(null)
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
    setStarting(true)
    try {
      const target =
        bot && prompt.trim() ? JSON.stringify([hostId, bot.key, args.photos.paths]) : null
      if (!target) {
        retry.current = null
      } else if (retry.current?.target !== target || retry.current.text !== prompt) {
        retry.current = { target, text: prompt, id: structuredSessionOperationId() }
      }
      const result = bot
        ? desktopClient && hostId
          ? await startLauncherBotChat({
              queryClient,
              desktopClient,
              hostId,
              bot,
              text: prompt,
              newChatId: retry.current?.id,
              photos: args.photos
            })
          : null
        : place && client
          ? await startLauncherThread({
              client,
              hostId,
              worktreeId: place.worktreeId,
              name: args.placeName,
              agent: isTuiAgent(args.agent) ? args.agent : null,
              prompt,
              sessionOptions: args.sessionOptions,
              hostSettings: args.hostSettings
            })
          : null
      if (!result) {
        return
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
      const draftWarning = await args.settleDraft(result.promptSent)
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
      setStarting(false)
    }
  }

  return { starting, start }
}
