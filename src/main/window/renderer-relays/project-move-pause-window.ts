import type { BrowserWindow, IpcMainEvent } from 'electron'
import {
  PROJECT_MOVE_PAUSE_PROTOCOL,
  projectMovePauseResponseSchema,
  type ProjectMovePauseRequest,
  type ProjectMovePauseResponse
} from '#shared/project/move/project-move-pause'
import {
  addFanoutListener,
  addFanoutListeners,
  type FanoutEventSource
} from '../../runtime/events/event-listener-fanout'

export type ProjectMovePauseWindow = {
  window: BrowserWindow
  /** Names the window to the user; absent for the main window, which nobody has to go and find. */
  title?: string
}

type Phase = 'prepare' | 'persist'
type PhaseRequest<P extends Phase> = Omit<
  Extract<ProjectMovePauseRequest, { phase: P }>,
  'requestId' | 'protocol' | 'phase'
>

export type ProjectMovePauseChannel = {
  ask: <P extends Phase>(
    phase: P,
    request: PhaseRequest<P>,
    timeoutMs: number
  ) => Promise<Extract<ProjectMovePauseResponse, { phase: P }>>
  /** The window closed, crashed or left the page that was asked. */
  isGone: () => boolean
  /** Ends the window's reservation, and with it a request still waiting for an answer. */
  release: () => void
}

/** One window's side of a pause: it answers only for itself, and is lost once its page goes. */
export function openProjectMovePauseChannel(
  replies: FanoutEventSource,
  { window }: ProjectMovePauseWindow,
  requestId: string
): ProjectMovePauseChannel {
  const { webContents } = window
  const envelope = { requestId, protocol: PROJECT_MOVE_PAUSE_PROTOCOL } as const
  let unavailable = window.isDestroyed() || webContents.isDestroyed()
  let finish: ((response: ProjectMovePauseResponse | Error) => void) | undefined
  const onUnavailable = (): void => {
    unavailable = true
    finish?.(new Error('project_move_pause_renderer_unavailable'))
  }
  const onNavigation = (
    _event: Electron.Event,
    _url: string,
    inPlace: boolean,
    mainFrame: boolean
  ): void => {
    if (mainFrame && !inPlace) {
      onUnavailable()
    }
  }
  const onResponse = (event: IpcMainEvent, value: unknown): void => {
    const response =
      event.sender === webContents ? projectMovePauseResponseSchema.safeParse(value) : null
    if (response?.success && response.data.requestId === requestId) {
      finish?.(response.data)
    }
  }
  const listeners = unavailable
    ? []
    : [
        addFanoutListener(replies, 'ui:projectMovePauseResponse', onResponse),
        addFanoutListener(window, 'closed', onUnavailable),
        addFanoutListeners(webContents, ['destroyed', 'render-process-gone'], onUnavailable),
        addFanoutListener(webContents, 'did-start-navigation', onNavigation)
      ]
  return {
    ask: async (phase, request, timeoutMs) => {
      if (unavailable) {
        throw new Error('project_move_pause_renderer_unavailable')
      }
      const response = await new Promise<ProjectMovePauseResponse | Error>((resolve) => {
        const timer = setTimeout(
          () => finish?.(new Error('project_move_pause_renderer_timeout')),
          timeoutMs
        )
        finish = (answer) => {
          clearTimeout(timer)
          finish = undefined
          resolve(answer)
        }
        try {
          webContents.send('ui:projectMovePause', { ...envelope, phase, ...request })
        } catch {
          onUnavailable()
        }
      })
      if (response instanceof Error) {
        throw response
      }
      if (response.phase === 'error') {
        throw new Error(response.error)
      }
      if (!isAnswerTo(response, phase)) {
        throw new Error('project_move_pause_invalid_phase')
      }
      return response
    },
    isGone: () => unavailable,
    release: () => {
      finish?.(new Error('project_move_pause_released'))
      if (!unavailable) {
        try {
          webContents.send('ui:projectMovePause', { ...envelope, phase: 'release' })
        } catch {
          /* The renderer no longer holds a live reservation. */
        }
      }
      for (const removeListener of listeners) {
        removeListener()
      }
    }
  }
}

function isAnswerTo<P extends Phase>(
  response: ProjectMovePauseResponse,
  phase: P
): response is Extract<ProjectMovePauseResponse, { phase: P }> {
  return response.phase === phase
}
